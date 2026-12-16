/* Convert explicit provisions into candidate overnight assignments. All civil dates use UTC
   day numbers for arithmetic so the user's time zone and DST cannot shift an overnight. */
(() => {
  'use strict';

  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
  const datePattern = '(?:\\d{4}-\\d{2}-\\d{2}|(?:' + months.join('|') + ')\\s+\\d{1,2},?\\s+\\d{4})';
  const weekdayPattern = '(?:' + weekdays.join('|') + ')';
  const timePattern = '(?:(?:1[0-2]|0?[1-9])(?::[0-5]\\d)?\\s*[ap]m|noon|midnight)';
  const schoolName = 'school(?:[\u2019\x27]s)?';
  const bell = '(?:dismissal|recess|drop[- ]off|start|beginning)';
  const bellFallback = '(?: \\(or at (?:the )?same time (?:of|as) (?:the )?' + schoolName +
    ' normal (?:recess|beginning|dismissal|start) if (?:this|it) is not a school day\\))?';
  const exchangeTime = '(?:' + timePattern + '|' + schoolName + ' ' + bell + bellFallback + ')';
  const parties = ['Father', 'Mother', 'Parent A', 'Parent B', 'Petitioner', 'Respondent'];
  const partyPattern = '(?:' + parties.join('|') + ')';
  const clause = source => new RegExp('^' + source + '$', 'i');
  const subject = '(?:the )?(?<parent>' + partyPattern + ')';
  const assigned = [
    clause(subject + ' (?:shall have|will have|has|is awarded) (?:residential parenting time|parenting time|physical custody|visitation) (?<body>.+)'),
    clause(subject + '[\u2019\x27]s parenting time (?:is|shall be|will be) (?<body>.+)'),
    clause('(?:the )?(?:child|children) (?:shall|will) (?:stay|be|reside) with ' + subject + ' (?<body>.+)'),
  ];

  const datedWindow = clause('(?:from )?(?<start>' + datePattern + ')(?: at (?<startTime>' + timePattern +
    '))? (?:until|to|ending(?: on)?) (?<end>' + datePattern + ')(?: at (?<endTime>' + timePattern + '))?');
  const datedNight = clause('(?:(?:overnight on|on the night of) (?<start>' + datePattern +
    ')|(?:on )?(?<night>' + datePattern + ') overnight)');
  const cadence = '(?<frequency>every other|alternating|alternate|every|each)';
  const recurringIntro = cadence + ' (?:(?:weekends?|weeks?)[, ]+)?(?:from )?';
  const startWeekday = '(?<start>' + weekdayPattern + ')';
  const endWeekday = '(?<end>' + weekdayPattern + ')';
  const startClock = '(?: at (?<startTime>' + exchangeTime + '))?';
  const endClock = '(?: at (?<endTime>' + exchangeTime + '))?';
  const explicitAnchor = '(?:,? (?:beginning|starting|commencing)(?: on)? (?<anchor>' + datePattern + '))?';
  const windowTail = startWeekday + startClock + ' (?<connector>until|to|through(?: through)?) ' +
    '(?:(?:the )?(?<next>next|following) )?' + endWeekday + endClock + explicitAnchor;
  const repeatingWindow = clause('(?:on )?' + recurringIntro + windowTail);
  const numberedWindow = clause('Week (?<week>[12])\\s*[-:\u2013\u2014]\\s*With ' + subject + ' from ' + windowTail);
  const repeatingNight = clause('(?:on )?' + cadence + ' ' + startWeekday +
    ' (?:night|overnight)' + explicitAnchor);
  const msPerDay = 86400000;

  function isoNumber(iso) {
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return NaN;
    const stamp = Date.parse(iso + 'T00:00:00Z');
    if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== iso) return NaN;
    return stamp / msPerDay;
  }
  function dayOfWeek(number) {
    return ((number + 4) % 7 + 7) % 7;
  }
  function asISO(value) {
    const monthDate = /^([a-z]+) (\d{1,2}),? (\d{4})$/i.exec(value);
    if (monthDate) {
      const month = 1 + months.findIndex(name => name.toLowerCase() === monthDate[1].toLowerCase());
      value = [monthDate[3], String(month).padStart(2, '0'), monthDate[2].padStart(2, '0')].join('-');
    }
    return Number.isFinite(isoNumber(value)) ? value : '';
  }
  function validAnchor(rule, value) {
    return dayOfWeek(isoNumber(value)) === rule.startDay;
  }
  function clockMinutes(clock) {
    if (/^noon$/i.test(clock)) return 720;
    const parsed = /^(\d{1,2})(?::(\d{2}))?\s*([ap])m$/i.exec(clock);
    if (!parsed) return NaN;
    return ((Number(parsed[1]) % 12) + (parsed[3].toLowerCase() === 'p' ? 12 : 0)) * 60 +
      Number(parsed[2] || 0);
  }

  function parseClause(text) {
    // Limit parsing to complete affirmative sentences. A conditional suffix, a second subject,
    // or text before the grant must never be dropped merely to obtain a match.
    const clean = text.replace(/^[\s•]*(?:§\s*)?\d+(?:\.\d+)*[.)]?\s+/, '')
      .replace(/\b([ap])\s*\.\s*m\.?\b\.?/gi, '$1M')
      .replace(/[.\s]+$/, '').replace(/\s+/g, ' ').trim();
    const numbered = numberedWindow.exec(clean);
    const grant = numbered || assigned.map(pattern => pattern.exec(clean)).find(Boolean);
    if (!grant) return null;
    const parent = parties.find(name => name.toLowerCase() === grant.groups.parent.toLowerCase());
    const body = grant.groups.body || '';
    const dated = numbered ? null : (datedWindow.exec(body) || datedNight.exec(body));
    const recurring = numbered || (dated ? null : (repeatingWindow.exec(body) || repeatingNight.exec(body)));
    if (!dated && !recurring) return null;
    const fields = (dated || recurring).groups;
    const rule = {parent, startDay:null, endDay:null, startDate:'', endDate:'', anchor:'',
      startTime:(fields.startTime || '').replace(/[ap]m$/i, m => m.toUpperCase()),
      endTime:(fields.endTime || '').replace(/[ap]m$/i, m => m.toUpperCase())};
    if (/midnight/i.test(rule.startTime + ' ' + rule.endTime) ||
        /\b12(?::00)?\s*AM\b/i.test(rule.startTime + ' ' + rule.endTime)) return null;
    if (dated) {
      rule.kind = 'dates';
      rule.startDate = asISO(fields.start || fields.night);
      if (!rule.startDate) return null;
      rule.endDate = fields.end ? asISO(fields.end)
        : new Date((isoNumber(rule.startDate) + 1) * msPerDay).toISOString().slice(0, 10);
      if (!Number.isFinite(isoNumber(rule.endDate)) || rule.endDate <= rule.startDate) return null;
      rule.label = rule.startDate + ' to ' + rule.endDate;
    } else {
      rule.kind = numbered || /other|alternat/i.test(fields.frequency) ? 'alternate' : 'weekly';
      rule.startDay = weekdays.findIndex(d => d.toLowerCase() === fields.start.toLowerCase());
      rule.endDay = fields.end ? weekdays.findIndex(d => d.toLowerCase() === fields.end.toLowerCase())
        : (rule.startDay + 1) % 7;
      if (/through/i.test(fields.connector || '') && !rule.endTime) return null;
      if (fields.next && rule.startDay !== rule.endDay) return null;
      if (rule.startDay === rule.endDay) {
        if (rule.kind !== 'alternate' || !fields.next || !fields.anchor ||
            clockMinutes(rule.startTime) !== clockMinutes(rule.endTime)) return null;
        rule.durationDays = 7;
      }
      if (fields.anchor) {
        rule.anchor = asISO(fields.anchor);
        if (!validAnchor(rule, rule.anchor)) return null;
      }
      const freq = numbered ? 'Week ' + fields.week : (rule.kind === 'alternate' ? 'Every other week' : 'Every week');
      rule.label = freq + ' · ' + weekdays[rule.startDay] + ' to ' +
        (rule.durationDays === 7 ? 'the following ' : '') + weekdays[rule.endDay];
    }
    return rule;
  }

  const scheduleWords = /\b(parenting\s+(?:time|plan)|visit(?:ation|s)?|custody|resid(?:e|ential)|overnights?|school|holidays?|summer|vacation|breaks?|exchange|week(?:end|ly|s)?|christmas|thanksgiving|birthdays?|parent|father|mother|petitioner|respondent|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?)\b/i;
  const exceptionWords = /\b(?:except|unless|subject to|provided that|supervis(?:ed|ion)|supersed\w*|suspend\w*|modif\w*|agreed|agreement|holidays?|vacations?|school break|prior order|previous order)\b/i;

  function extract(pages) {
    const rules = [], review = [];
    let scope = '';
    for (const {page, text} of pages) {
      if (!text || !text.trim()) {
        review.push({page, excerpt:'', reason:'No readable text on this page. Check the original PDF.'});
        continue;
      }
      // Keep wrapped lines within a sentence, retain abbreviations such as p.m.,
      // and leave semicolons attached so a qualification cannot disappear.
      const parts = text.replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+|(?<=[.!?])\s+(?=[A-Z“"(\d])/u);
      const sections = [];
      // A number with a trailing period often occupies its own extracted line.
      for (let i = 0; i < parts.length; i++) {
        const piece = parts[i];
        if (/^\s*(?:§\s*)?\d+(?:\.\d+)*[.)]\s*$/.test(piece) && i + 1 < parts.length) {
          sections.push(piece.trim() + ' ' + parts[++i]);
        } else sections.push(piece);
      }
      for (const section of sections) {
        let excerpt = section.replace(/\s+/g, ' ').trim();
        if (!excerpt) continue;
        const heading = excerpt.replace(/^(?:§\s*)?\d+(?:\.\d+)*[.)]?\s+/, '');
        const lastLine = section.trim().split(/\n/).at(-1).trim().replace(/^(?:§\s*)?\d+(?:\.\d+)*[.)]?\s+/, '');
        const schoolHeading = /^(?:(?:(?:weekly|regular|residential) schedule|parenting time)\s*[-:\u2013\u2014]?\s*)?(?:(?:for|during) (?:the )?)?school[- ]year(?: parenting time| schedule)?[.:]?$/i;
        if (schoolHeading.test(heading) || schoolHeading.test(lastLine)) {
          scope = 'school';
        } else if (/^(?:[a-z ]*\b(?:holidays?|vacations?|supervised|exceptions?|summer|spring break|winter break)\b[a-z ]*)[.:]?$/i.test(heading) ||
            /^(?:if|unless|provided|subject to|only if|in the event)\b[^.!?]*[:;,]$/i.test(heading)) {
          scope = 'qualified';
        } else if (/^(?:(?:regular|year[- ]round|standard) (?:parenting(?: time)?|residential) schedule|regular parenting time)[.:]?$/i.test(heading)) {
          scope = '';
        }
        // A scoped introduction explicitly announcing an alternating-week list may
        // share a PDF sentence with its first row. Keep other prefatory text intact.
        const lead = /^(?:the )?(?:father|mother|parent [ab]|petitioner|respondent) shall have parenting time(?: with [\p{L} '-]+)? on an alternating week schedule as follows:\s*(Week [12]\s*[-:\u2013\u2014].+)$/iu.exec(excerpt);
        if (lead && !/\b(?:only|if|unless|subject|supervis\w*|during|when|provided|pending|until)\b/i.test(excerpt.slice(0, excerpt.indexOf(lead[1])))) {
          excerpt = lead[1];
        }
        const rule = parseClause(excerpt);
        if (rule && !scope) {
          rules.push({...rule, id:'p' + page + '-r' + (rules.length + 1), page, excerpt});
        } else if (scheduleWords.test(excerpt) || exceptionWords.test(excerpt)) {
          review.push({page, excerpt, reason:scope === 'school'
            ? 'Check the applicable school term and its exceptions before entering these overnights.'
            : scope === 'qualified' || exceptionWords.test(excerpt)
            ? 'Check exceptions, limits or priority in the judgment.'
            : 'Review this provision. Its overnight dates could not be determined automatically.'});
        }
      }
    }
    return {rules, review};
  }

  function day(rules, iso) {
    const number = isoNumber(iso);
    const applicable = [], assignedParents = new Set(), pendingParents = new Set();
    if (!Number.isFinite(number)) return {status:'unassigned', parent:'', rules:[]};
    for (const rule of rules) {
      if (!rule || !rule.parent) continue;
      let pending = false;
      if (rule.kind === 'dates') {
        if (number < isoNumber(rule.startDate) || number >= isoNumber(rule.endDate) ||
            !Number.isFinite(isoNumber(rule.startDate)) || !Number.isFinite(isoNumber(rule.endDate))) continue;
      } else if (rule.kind === 'weekly' || rule.kind === 'alternate') {
        if (![rule.startDay, rule.endDay].every(value => Number.isInteger(value) && value >= 0 && value <= 6)) continue;
        const offset = (dayOfWeek(number) - rule.startDay + 7) % 7;
        const span = rule.startDay === rule.endDay && rule.kind === 'alternate' && rule.durationDays === 7
          ? 7 : (rule.endDay - rule.startDay + 7) % 7;
        if (offset >= span) continue;
        if (rule.anchor) {
          if (!validAnchor(rule, rule.anchor)) continue;
          const elapsed = number - offset - isoNumber(rule.anchor);
          if (elapsed < 0 || (rule.kind === 'alternate' && elapsed % 14 !== 0)) continue;
        } else {
          pending = rule.kind === 'alternate';
        }
      } else continue;
      applicable.push(rule);
      (pending ? pendingParents : assignedParents).add(rule.parent);
    }
    if (assignedParents.size === 0) return {status:'unassigned', parent:'', rules:applicable};
    const [parent] = assignedParents;
    if (assignedParents.size > 1 || [...pendingParents].some(candidate => candidate !== parent)) {
      return {status:'conflict', parent:'', rules:applicable};
    }
    return {status:'scheduled', parent, rules:applicable};
  }

  globalThis.PersonalRules = Object.freeze({extract, day, validAnchor});
})();
