'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const api = window.PersonalAPI;
  const engine = window.PersonalRules;
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const monthFormat = new Intl.DateTimeFormat('en-US', {month:'long', year:'numeric'});
  const dayFormat = new Intl.DateTimeFormat('en-US', {weekday:'long', month:'long', day:'numeric', year:'numeric'});
  let user = null, session = 0, importSerial = 0, saved = null, draft = null;
  let savedURL = '', draftURL = '', busy = false, saving = false, stale = false;
  let configured = false, selected = localISO(new Date());
  let colors = new Map();

  function el(tag, text, klass) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (klass) element.className = klass;
    return element;
  }
  function localISO(date) {
    return [String(date.getFullYear()).padStart(4,'0'),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
  }
  function dateFrom(iso) { return new Date(iso + 'T12:00:00'); }
  function errorText(error, fallback) { return typeof error?.message === 'string' ? error.message : fallback; }
  function revoke(url) { if (url) URL.revokeObjectURL(url); }
  function pdfLink(url, page, label, top) {
    const pageNumber = Number.isInteger(page) && page > 0 ? page : 1;
    const link = el('a', label || 'Judgment · page ' + pageNumber);
    const offset = Number.isFinite(top) && top >= 0 ? '&view=FitH,' + Math.round(top * 96 / 72) : '';
    link.href = url + '#page=' + pageNumber + offset;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }
  function verifiedProfile(record) {
    const value = record?.rules?.length === 1 ? record.rules[0] : null;
    return value?.kind === 'verified-plan-v1' && value.days && value.rules && value.planSource?.targets &&
      Array.isArray(value.review) ? value : null;
  }
  function displayedProfile() { return draft?.profile || verifiedProfile(saved); }
  function discardDraft() {
    if (draft?.profile) $('saved-panel').hidden = !saved;
    ++importSerial;
    revoke(draftURL);
    draftURL = '';
    draft = null;
    $('draft-panel').hidden = true;
    $('draft-name').textContent = '';
    $('draft-source').removeAttribute('href');
    $('verified-summary').hidden = true;
    $('verified-summary').replaceChildren();
    $('calendar-preview-heading').hidden = true;
    $('saved-panel').setAttribute('aria-label','Saved calendar');
    $('draft-rules').replaceChildren();
    $('draft-rules').inert = $('manual-box').inert = false;
    $('draft-issue-list').replaceChildren();
    $('manual-form').reset();
    $('manual-box').open = false;
    $('draft-issues').open = false;
    $('file-picker').value = '';
    $('draft-status').textContent = '';
  }
  function discardSaved() {
    revoke(savedURL);
    savedURL = '';
    saved = null;
    colors.clear();
    $('saved-panel').hidden = true;
    $('saved-issues').open = false;
    $('file-line').textContent = '';
    $('source-open').removeAttribute('href');
    for (const id of ['days','legend','day-details','saved-issue-list','month-label']) $(id).replaceChildren();
    selected = localISO(new Date());
  }
  function updateActions() {
    const active = Boolean(user);
    $('file-actions').hidden = !active || busy || !saved;
    $('empty').hidden = !active || busy || !!saved || !!draft;
    $('source-open').hidden = !saved;
    $('upload-top').disabled = saving || stale;
    $('upload-empty').disabled = saving || stale;
    $('cancel-draft').disabled = saving;
    $('reload-saved').hidden = !active || !stale;
    if (draft) {
      $('save-import').disabled = busy || saving || stale ||
        (!draft.profile && !draft.rules.some(rule => draft.enabled.has(rule.id)));
      $('save-import').textContent = saving ? 'Saving…' : (saved ? 'Update my calendar' : 'Save calendar');
    }
  }

  function onSession(nextUser) {
    if (nextUser && user?.id === nextUser.id) return;
    ++session;
    busy = !!nextUser;
    saving = false;
    stale = false;
    user = nextUser;
    discardDraft();
    discardSaved();
    $('work-status').textContent = '';
    $('account-email').textContent = user?.email || '';
    $('account-bar').hidden = !user;
    $('workspace').hidden = !user;
    $('auth').hidden = !!user;
    $('google-sign-in').disabled = !configured;
    $('auth-status').textContent = configured ? '' : 'Account setup is pending. Uploads will open here when sign-in is available.';
    updateActions();
    if (user) loadCalendar();
  }
  async function loadCalendar() {
    const current = session;
    busy = true;
    stale = false;
    $('work-status').textContent = 'Loading your calendar…';
    updateActions();
    try {
      const result = await api.load();
      if (session !== current) return;
      discardSaved();
      if (result) showSaved(result, true);
      $('work-status').textContent = '';
    } catch (e) {
      if (session !== current) return;
      stale = true;
      $('work-status').textContent = errorText(e, 'Your calendar could not be loaded.');
    } finally {
      if (session === current) { busy = false; updateActions(); }
    }
  }

  $('google-sign-in').addEventListener('click', async event => {
    const button = event.currentTarget;
    if (!configured || button.disabled) return;
    button.disabled = true;
    $('auth-status').textContent = 'Opening Google sign-in…';
    try {
      await api.signInWithGoogle();
    } catch (e) {
      $('auth-status').textContent = errorText(e, 'Could not open Google sign-in.');
      button.disabled = false;
    }
  });
  $('sign-out').addEventListener('click', async () => {
    try { await api.signOut(); }
    catch { if (!user) $('auth-status').textContent = 'Signed out on this device. The account service could not confirm the remote sign-out.'; }
  });
  $('reload-saved').addEventListener('click', () => {
    if (draft && !window.confirm('Discard this import and load the calendar saved on your account?')) return;
    discardDraft();
    loadCalendar();
  });
  for (const id of ['upload-empty','upload-top']) $(id).addEventListener('click', () => {
    if (user && !saving && !stale) $('file-picker').click();
  });
  $('file-picker').addEventListener('change', async () => {
    const file = $('file-picker').files[0];
    $('file-picker').value = '';
    if (!file || !user || busy || saving || stale) return;
    const current = ++importSerial;
    busy = true;
    $('work-status').textContent = 'Reading judgment pages…';
    updateActions();
    try {
      const pages = await window.PersonalPDF.read(file);
      if (current !== importSerial) return;
      const match = await api.matchImport(file);
      if (current !== importSerial) return;
      const profile = match === null ? null : verifiedProfile({rules:[match]});
      if (match && !profile) throw new Error('The account’s matched schedule could not be opened.');
      const {rules, review} = profile ? {rules:[],review:[]} : engine.extract(pages);
      discardDraft();
      draft = {file, profile, rules, review, pages:pages.length, enabled:new Set(rules.map(rule => rule.id))};
      draftURL = URL.createObjectURL(new Blob([file], {type:'application/pdf'}));
      $('work-status').textContent = '';
      renderDraft();
      $('draft-title').focus();
    } catch (e) {
      if (current !== importSerial) return;
      $('work-status').textContent = errorText(e,'Could not read this PDF. Try an unlocked, searchable copy.');
    } finally {
      if (current === importSerial || draft?.file === file) { busy = false; updateActions(); }
    }
  });
  $('cancel-draft').addEventListener('click', () => {
    if (saving) return;
    discardDraft();
    busy = false;
    $('work-status').textContent = '';
    if (saved) displayCalendar(verifiedProfile(saved), false, true);
    updateActions();
  });

  function reference(item, url, heading) {
    const part = el('div', undefined, 'reference');
    part.append(el('h3', heading));
    if (item.excerpt) part.append(el('blockquote', item.excerpt));
    part.append(pdfLink(url,item.page));
    return part;
  }
  function issueList(id, issues, url) {
    const list = $(id);
    list.replaceChildren();
    for (const item of issues) list.append(reference(item,url,item.reason));
  }
  function renderDraft() {
    $('draft-panel').hidden = false;
    $('draft-name').textContent = draft.file.name + ' · ' + draft.pages + (draft.pages === 1 ? ' page' : ' pages');
    $('draft-source').href = draftURL + '#page=1';
    $('manual-page').max = draft.pages;
    $('manual-box').hidden = Boolean(draft.profile);
    $('verified-summary').hidden = !draft.profile;
    if (draft.profile) {
      $('review-guide').textContent = 'This exact PDF matched the reviewed schedule for your account. Open dates below to compare the rotation, holiday overrides and source provisions before saving.';
      const profile = draft.profile;
      const dates = Object.keys(profile.days).sort();
      const exchanges = Object.values(profile.days).reduce((count, day) => count + day.exchanges.length, 0);
      const summary = $('verified-summary');
      summary.replaceChildren(el('strong', dates.length + ' dates matched to the existing calendar'));
      summary.append(el('p', dayFormat.format(dateFrom(dates[0])) + ' through ' +
        dayFormat.format(dateFrom(dates.at(-1))) + ' · ' + exchanges + ' exchanges'));
      summary.append(planLinks(profile,
        ['2.1','2.2','2.3.1','2.5.1','2.5.3','4.5'].filter(key => Object.hasOwn(profile.rules, key)),draftURL));
      summary.append(el('p', 'Dates with unresolved assumptions retain their review flags.'));
    } else if (saved) {
      displayCalendar(verifiedProfile(saved), false, true);
    }
    if (!draft.profile) {
      $('review-guide').textContent = draft.rules.length
        ? 'Check each proposed overnight assignment against the PDF. Select the assignments to use and review any exceptions below.'
        : 'No overnight assignments were recognized. Check the source pages and add a dated assignment from the judgment to create a calendar.';
    }
    $('draft-rules').replaceChildren();
    for (const rule of draft.rules) {
      const card = el('div', undefined, 'rule');
      const label = el('label', undefined, 'rule-heading');
      const include = el('input');
      include.type = 'checkbox';
      include.checked = draft.enabled.has(rule.id);
      include.addEventListener('change', () => {
        if (include.checked) draft.enabled.add(rule.id);
        else draft.enabled.delete(rule.id);
        updateActions();
      });
      label.append(include, el('span',rule.parent + ' · ' + rule.label));
      card.append(label, el('blockquote',rule.excerpt), pdfLink(draftURL,rule.page));
      if (rule.kind === 'alternate') {
        const anchorLabel = el('label','First confirmed ' + weekdays[rule.startDay] + ' for this rotation');
        const anchor = el('input');
        anchor.type = 'date';
        anchor.value = rule.anchor;
        anchor.addEventListener('input', () => { rule.anchor = anchor.value; $('draft-status').textContent = ''; });
        anchorLabel.append(anchor);
        card.append(anchorLabel);
      }
      $('draft-rules').append(card);
    }
    $('draft-issues').hidden = draft.review.length === 0;
    $('draft-issues-title').textContent = 'Provisions to review (' + draft.review.length + ')';
    issueList('draft-issue-list',draft.review,draftURL);
    $('save-note').textContent = saved
      ? 'Saving replaces the judgment and schedule in your account on all devices.'
      : 'Saving adds the PDF and selected assignments to your account.';
    if (draft.profile) displayCalendar(draft.profile, true, true);
    updateActions();
  }
  $('manual-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!draft || draft.profile || saving) return;
    const enteredParent = $('manual-parent').value.trim().replace(/\s+/g,' '), excerpt = $('manual-excerpt').value.trim();
    const knownParents = [...draft.rules.map(rule => rule.parent),'Father','Mother','Parent A','Parent B','Petitioner','Respondent'];
    const parent = knownParents.find(p => p.toLowerCase() === enteredParent.toLowerCase()) || enteredParent;
    const startDate = $('manual-start').value, endDate = $('manual-end').value, page = Number($('manual-page').value);
    const calendarDate = /^\d{4}-\d{2}-\d{2}$/;
    if (!parent || !excerpt || !Number.isInteger(page) || page < 1 || page > draft.pages ||
        !calendarDate.test(startDate) || !calendarDate.test(endDate) || endDate <= startDate) {
      $('draft-status').textContent = 'Enter a parent, wording from a valid source page and an end date after the first overnight.';
      return;
    }
    const id = 'manual-' + draft.rules.length;
    draft.rules.push({id,kind:'dates',parent,label:startDate + ' to ' + endDate,page,excerpt,
      startDate,endDate,startDay:null,endDay:null,anchor:'',startTime:'',endTime:''});
    draft.enabled.add(id);
    $('manual-form').reset();
    $('manual-box').open = false;
    $('draft-status').textContent = 'Dated assignment added to the review.';
    renderDraft();
  });

  $('save-import').addEventListener('click', async () => {
    if (!draft || busy || saving || stale) return;
    const current = session;
    const rules = draft.profile ? [draft.profile] : draft.rules.filter(rule => draft.enabled.has(rule.id));
    if (!rules.length) return;
    for (const rule of rules) {
      if (rule.kind === 'alternate' && !engine.validAnchor(rule,rule.anchor)) {
        $('draft-status').textContent = 'Choose a confirmed ' + weekdays[rule.startDay] + ' start date for the alternating rule on page ' + rule.page + ', or clear its checkbox.';
        return;
      }
    }
    const omitted = draft.rules.filter(rule => !draft.enabled.has(rule.id)).map(rule => ({
      page:rule.page, excerpt:rule.excerpt, reason:'This assignment was omitted during review.'
    }));
    const record = {filename:draft.file.name, pdf:new Blob([draft.file], {type:'application/pdf'}), rules, review:[...draft.review, ...omitted]};
    saving = true;
    $('draft-status').textContent = 'Saving judgment and schedule…';
    // Block changes to review choices while the atomic replacement is in flight.
    $('draft-rules').inert = $('manual-box').inert = true;
    updateActions();
    try {
      const version = await api.save({...record, expectedVersion:saved?.version || 0});
      if (session !== current) return;
      discardDraft();
      discardSaved();
      showSaved({...record, version},true);
      $('work-status').textContent = 'Your calendar is saved.';
    } catch (e) {
      if (session !== current) return;
      stale = e.code === 'CONFLICT';
      $('draft-status').textContent = errorText(e,'The calendar could not be saved. Try again.');
    } finally {
      if (session === current) {
        saving = false;
        $('draft-rules').inert = $('manual-box').inert = false;
        updateActions();
      }
    }
  });

  function showSaved(record, chooseDate) {
    saved = record;
    savedURL = URL.createObjectURL(record.pdf);
    $('source-open').href = savedURL + '#page=1';
    $('file-line').textContent = record.filename;
    displayCalendar(verifiedProfile(record), false, chooseDate);
  }
  function displayCalendar(profile, preview, chooseDate) {
    $('saved-panel').hidden = false;
    $('calendar-preview-heading').hidden = !preview;
    $('saved-panel').setAttribute('aria-label', preview ? 'Calendar preview' : 'Saved calendar');
    if (profile) {
      $('saved-issues').hidden = !profile.review.length;
      $('saved-issues-title').textContent = 'Assumptions and dates to review';
      const review = $('saved-issue-list');
      review.replaceChildren();
      for (const [heading, detail] of profile.review) {
        const item = el('div',undefined,'reference');
        item.append(el('h3',heading),el('p',detail));
        review.append(item);
      }
    } else {
      $('saved-issues').hidden = !saved.review.length;
      $('saved-issues-title').textContent = saved.review.length + (saved.review.length === 1 ? ' provision needs' : ' provisions need') + ' review. Check these for exceptions to the calendar.';
      issueList('saved-issue-list',saved.review,savedURL);
    }
    const parents = profile
      ? [...new Set(Object.values(profile.days).map(day => day.overnight))]
      : [...new Set(saved.rules.map(rule => rule.parent))];
    colors = new Map();
    for (const parent of parents) {
      if (/^(father|parent a|petitioner)$/i.test(parent)) colors.set(parent,'blue');
      if (/^(mother|parent b|respondent)$/i.test(parent)) colors.set(parent,'orange');
    }
    for (const parent of parents) {
      if (!colors.has(parent)) colors.set(parent,!Array.from(colors.values()).includes('blue') ? 'blue' : 'orange');
    }
    $('legend').replaceChildren();
    for (const [parent,color] of colors) $('legend').append(el('span',parent,'chip ' + color));
    if (chooseDate && profile) {
      const dates = Object.keys(profile.days).sort();
      if (!Object.hasOwn(profile.days,selected)) selected = dates.find(date => date >= selected) || dates.at(-1);
    } else if (chooseDate && saved.rules.length && saved.rules.every(rule => rule.kind === 'dates')) {
      const today = localISO(new Date());
      const dates = saved.rules.map(rule => rule.startDate).sort();
      if (!saved.rules.some(rule => rule.startDate <= today && today < rule.endDate)) selected = dates.find(day => day >= today) || dates[dates.length-1];
    }
    renderMonth();
  }
  function renderMonth() {
    const current = dateFrom(selected);
    const year = current.getFullYear(), month = current.getMonth();
    $('month-label').textContent = monthFormat.format(current);
    const grid = $('days');
    grid.replaceChildren();
    const today = localISO(new Date());
    const profile = displayedProfile();
    const offset = new Date(year,month,1,12).getDay();
    for (let blank=0; blank < offset; blank++) grid.append(el('span'));
    const count = new Date(year,month+1,0,12).getDate();
    for (let i=1; i <= count; i++) {
      const date = new Date(year,month,i,12), iso = localISO(date);
      const planDay = profile?.days[iso];
      const day = profile
        ? {status:'scheduled',parent:planDay?.overnight}
        : engine.day(saved.rules,iso);
      const label = day.status === 'conflict' ? 'Conflict' : day.parent;
      const color = day.status === 'conflict' ? 'amber' : (colors.get(day.parent) || '');
      const btn = el('button', undefined, 'day ' + color + (iso === today ? ' today' : ''));
      btn.type = 'button';
      const description = [label || 'No assigned overnight', planDay?.rotation, planDay?.badge,
        planDay?.review?.length ? 'Review flagged' : ''].filter(Boolean).join(', ');
      btn.setAttribute('aria-label',dayFormat.format(date) + ', ' + description);
      btn.setAttribute('aria-pressed',String(iso === selected));
      btn.append(el('b',String(i)));
      if (label) btn.append(el('small',label));
      if (planDay?.badge) btn.append(el('small',planDay.badge,'plan-day-note'));
      if (planDay?.review?.length) btn.append(el('small','Review','plan-day-note'));
      btn.addEventListener('click', () => {
        const previous = grid.querySelector('[aria-pressed=true]');
        if (previous) previous.setAttribute('aria-pressed','false');
        selected = iso;
        btn.setAttribute('aria-pressed','true');
        renderDetails();
      });
      grid.append(btn);
    }
    renderDetails();
  }
  function renderDetails() {
    const pane = $('day-details');
    pane.replaceChildren(el('h2',dayFormat.format(dateFrom(selected))));
    const profile = displayedProfile();
    if (profile) {
      const date = profile.days[selected];
      if (date) renderPlanDetails(pane, date, profile, draft?.profile ? draftURL : savedURL);
      else pane.append(el('p','The matched judgment schedule does not cover this date.'));
      return;
    }
    const day = engine.day(saved.rules,selected);
    if (day.status === 'scheduled') pane.append(el('span',day.parent + ' overnight','chip ' + colors.get(day.parent)));
    else if (day.status === 'conflict') pane.append(el('p','Selected provisions overlap for different parents. Check the judgment before using this date.','notice'));
    else pane.append(el('p','No confirmed assignment covers this overnight.'));
    if (saved.review.length) pane.append(el('p','The judgment has provisions to review. Exceptions may affect this date.','hint'));
    for (const rule of day.rules) {
      const entry = reference(rule,savedURL,rule.parent + ' · ' + rule.label);
      if (rule.startTime || rule.endTime) {
        const timing = [rule.startTime && 'starts at ' + rule.startTime,rule.endTime && 'ends at ' + rule.endTime].filter(Boolean).join(' and ');
        entry.insertBefore(el('p','The period ' + timing + '.','hint'),entry.querySelector('blockquote,a'));
      }
      pane.append(entry);
    }
  }
  function planLinks(profile, refs, url) {
    const links = el('div',undefined,'plan-references');
    for (const key of new Set(refs)) {
      if (!Object.hasOwn(profile.planSource.targets,key) || !Object.hasOwn(profile.rules,key)) continue;
      const [section, title] = profile.rules[key];
      const {page, top} = profile.planSource.targets[key];
      links.append(pdfLink(url,page,'Section ' + section + (key.startsWith('3.') ? ' · ' + title : ''),top));
    }
    return links;
  }
  function planDetailGroup(title, entries, profile, url) {
    const group = el('section',undefined,'plan-detail-group');
    group.append(el('h3',title));
    for (const {heading, detail, refs} of entries) {
      const item = el('div',undefined,'plan-detail-item');
      item.append(el('strong',heading));
      for (const text of detail.filter(Boolean)) item.append(el('p',text));
      item.append(planLinks(profile,refs,url));
      group.append(item);
    }
    return group;
  }
  function renderPlanDetails(pane,date,profile,url) {
    const context = el('div');
    context.append(el('span',date.overnight + ' overnight','chip ' + colors.get(date.overnight)));
    const week = 'Week ' + date.week;
    context.append(el('p',date.rotation.includes(week) ? date.rotation : date.rotation + ' · ' + week));
    if (date.rotationNote) context.append(el('p',date.rotationNote,'hint'));
    if (date.school) context.append(el('p','School · ' + date.school,'hint'));
    pane.append(context);
    if (date.review.length) {
      const warning = el('div',undefined,'notice plan-review');
      warning.append(el('strong','Review before relying on this date'));
      for (const note of date.review) warning.append(el('p',note));
      pane.append(warning);
    }
    pane.append(planDetailGroup('Day timeline',date.segments.map(segment => ({
      heading:segment.start + ' to ' + segment.end + ' · ' + segment.parent,
      detail:[segment.reason],refs:segment.refs
    })),profile,url));
    if (date.exchanges.length) {
      pane.append(planDetailGroup('Exchanges',date.exchanges.map(exchange => ({
        heading:exchange.time + ' · ' + exchange.old + ' → ' + exchange.new,
        detail:[exchange.loc,exchange.reason,exchange.status],refs:[...exchange.refs,...exchange.locrefs]
      })),profile,url));
    } else {
      pane.append(el('p','No parent-to-parent exchange scheduled.','hint'));
    }
    if (date.windows.length) pane.append(planDetailGroup('Holiday and vacation rules', date.windows.map(window => ({
      heading:window.title + ' · ' + window.parent,detail:[window.start + ' to ' + window.end,window.status],refs:window.refs
    })),profile,url));
    for (const note of date.notes) pane.append(el('p',note));
    if (date.refs.length) {
      const refs = el('details');
      refs.append(el('summary','Parenting plan references'));
      for (const key of date.refs) {
        if (!Object.hasOwn(profile.rules,key)) continue;
        const [, title, , excerpt] = profile.rules[key];
        const entry = el('div',undefined,'reference');
        entry.append(el('h3',title),el('blockquote',excerpt),planLinks(profile,[key],url));
        refs.append(entry);
      }
      pane.append(refs);
    }
  }
  function stepMonth(offset) {
    const day = dateFrom(selected);
    const next = new Date(day.getFullYear(),day.getMonth()+offset,1,12);
    next.setDate(Math.min(day.getDate(),new Date(next.getFullYear(),next.getMonth()+1,0,12).getDate()));
    selected = localISO(next);
    renderMonth();
  }
  $('prev').addEventListener('click',() => stepMonth(-1));
  $('next').addEventListener('click',() => stepMonth(1));
  $('today').addEventListener('click',() => { selected = localISO(new Date()); renderMonth(); });
  // A history snapshot must not reveal a prior account when a shared device changes hands.
  window.addEventListener('pagehide', event => { if (event.persisted) onSession(null); });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  async function init() {
    try {
      const state = await api.ready();
      configured = state.configured;
      api.onAuthChange(onSession);
      onSession(state.user);
      if (state.error) $('auth-status').textContent = state.error;
    } catch {
      $('auth-status').textContent = 'Sign-in could not be loaded. Refresh the page to try again.';
    }
  }
  init();
})();
