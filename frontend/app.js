/**
 * zlibrary —— 工具前端逻辑（原生 JS，无构建）。
 *
 * 搜索/下载走后端；账号密码只在添加账号时提交一次，成功后立即清空 DOM，
 * 前端不保存任何密钥。
 */
(function () {
  'use strict';

  var bridge = window.MyBooksToolBridge || null;
  var i18n = window.MyBooksToolI18n.create();
  var toolId = (bridge && bridge.toolId) || 'zlibrary';
  var POLL_MS = 2000;

  function el(id) {
    return document.getElementById(id);
  }

  var dom = {
    healthBtn: el('health-btn'),
    healthStatus: el('health-status'),
    healthPanel: el('health-panel'),
    healthDetail: el('health-detail'),
    settingsBtn: el('settings-btn'),
    settingsPanel: el('settings-panel'),
    entryInput: el('entry-input'),
    dnsSelect: el('dns-select'),
    timeoutInput: el('timeout-input'),
    maxmbInput: el('maxmb-input'),
    concurrencyInput: el('concurrency-input'),
    tagInput: el('tag-input'),
    rotationSelect: el('rotation-select'),
    guestInput: el('guest-input'),
    saveBtn: el('save-btn'),
    qInput: el('q-input'),
    searchBtn: el('search-btn'),
    advBtn: el('adv-btn'),
    advPanel: el('adv-panel'),
    langSelect: el('lang-select'),
    orderSelect: el('order-select'),
    extChecks: el('ext-checks'),
    exactInput: el('exact-input'),
    yearfromInput: el('yearfrom-input'),
    yeartoInput: el('yearto-input'),
    notice: el('notice'),
    error: el('error'),
    done: el('done'),
    doneText: el('done-text'),
    doneClose: el('done-close'),
    openBook: el('open-book'),
    activeJobs: el('active-jobs'),
    activeJobList: el('active-job-list'),
    results: el('results'),
    resultList: el('result-list'),
    sourceNote: el('source-note'),
    prevBtn: el('prev-btn'),
    nextBtn: el('next-btn'),
    pageInfo: el('page-info'),
    accountsToggle: el('accounts-toggle'),
    accountsRefresh: el('accounts-refresh'),
    accountsPanel: el('accounts-panel'),
    accountQuotaSummary: el('account-quota-summary'),
    accountQuotaValue: el('account-quota-value'),
    accountQuotaBar: el('account-quota-bar'),
    accountQuotaFill: el('account-quota-fill'),
    accountQuotaStatus: el('account-quota-status'),
    accountList: el('account-list'),
    accountLabel: el('account-label'),
    accountMode: el('account-mode'),
    cookieFields: el('cookie-fields'),
    passwordFields: el('password-fields'),
    remixUserid: el('remix-userid'),
    remixUserkey: el('remix-userkey'),
    bsrvInput: el('bsrv-input'),
    accountEmail: el('account-email'),
    accountPassword: el('account-password'),
    accountSavePassword: el('account-save-password'),
    addAccountBtn: el('add-account-btn'),
    accountNotice: el('account-notice'),
    accountCredentialsEditor: el('account-credentials-editor'),
    accountEditTarget: el('account-edit-target'),
    accountEditEmail: el('account-edit-email'),
    accountEditPassword: el('account-edit-password'),
    accountEditSave: el('account-edit-save'),
    accountEditCancel: el('account-edit-cancel'),
    accountEditNotice: el('account-edit-notice'),
    uploadNotice: el('upload-notice'),
    uploadError: el('upload-error'),
    uploadDrafts: el('upload-drafts'),
    libraryQ: el('library-q'),
    librarySearchBtn: el('library-search-btn'),
    libraryResults: el('library-results'),
    libraryNote: el('library-note'),
    libraryResultList: el('library-result-list'),
    libraryPages: el('library-pages'),
    libraryPrevBtn: el('library-prev-btn'),
    libraryNextBtn: el('library-next-btn'),
    libraryPageInfo: el('library-page-info'),
    tabDownload: el('tab-download'),
    tabUpload: el('tab-upload'),
    pageDownload: el('page-download'),
    pageUpload: el('page-upload'),
    boxRefreshBtn: el('box-refresh-btn'),
    boxAccount: el('box-account'),
    boxTabDrafts: el('box-tab-drafts'),
    boxTabUploaded: el('box-tab-uploaded'),
    boxError: el('box-error'),
    boxList: el('box-list'),
    uploadAccountSelect: el('upload-account-select'),
  };

  var state = {
    settings: null,
    meta: null,
    accounts: [],
    results: [],
    source: '',
    origin: '',
    q: '',
    page: 1,
    searching: false,
    jobs: {},
    jobByToken: {},
    pollTimer: null,
    lastError: null,
    doneTitle: '',
    doneTimer: null,
    refreshingAccounts: false,
    loadingAccounts: false,
    accountsLoaded: false,
    editingAccountId: '',
    savingCredentials: false,
    uploadDrafts: [],
    activeTab: 'download',
    libraryBooks: [],
    librarySearching: false,
    libraryLoaded: false,
    libraryQuery: '',
    libraryPage: 1,
    libraryTotalPages: 0,
    libraryTotalItems: 0,
    boxLoading: false,
    boxLoaded: false,
    boxTab: 'drafts',
    boxDrafts: [],
    boxUploaded: [],
    boxAccount: '',
    uploadAccountId: '',
  };

  function jobIsActive(job) {
    return !!job && (job.status === 'queued' || job.status === 'running'
      || job.status === 'starting');
  }

  function activeJobForToken(token) {
    var jobId = state.jobByToken[token];
    var job = jobId ? state.jobs[jobId] : null;
    return jobIsActive(job) ? job : null;
  }

  function anyJobActive() {
    return Object.keys(state.jobs).some(function (jobId) {
      return jobIsActive(state.jobs[jobId]);
    });
  }

  // ------------------------------------------------------------------ 基础

  function api(path, options) {
    if (bridge && typeof bridge.fetch === 'function') {
      return bridge.fetch(path, options).catch(function () {
        return rawApi(path, options);
      });
    }
    return rawApi(path, options);
  }

  function rawApi(path, options) {
    return fetch('/api/toolbox/tool/' + toolId + '/' + path, Object.assign({
      credentials: 'include',
    }, options || {})).then(function (resp) {
      return resp.json();
    });
  }

  function postJson(path, data) {
    return api(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data || {}),
    });
  }

  function applyTheme(theme) {
    document.body.setAttribute('data-theme', theme);
  }

  applyTheme((bridge && bridge.theme) || 'light');
  if (bridge && bridge.onThemeChange) {
    bridge.onThemeChange(applyTheme);
  }

  function notify(message, kind) {
    if (bridge && bridge.notify) {
      bridge.notify(message, kind || 'info');
    }
  }

  function hostConfirm(options) {
    var opts = options || {};
    if (bridge && typeof bridge.confirm === 'function') {
      return Promise.resolve(bridge.confirm(opts));
    }
    return Promise.resolve(window.confirm(opts.message || ''));
  }

  // ------------------------------------------------------------------ 设置

  function loadConfig() {
    return api('config').then(function (rsp) {
      if (!rsp || rsp.err !== 'ok' || !rsp.data) {
        renderError(rsp || { err: 'request_failed' });
        return;
      }
      state.settings = rsp.data;
      state.meta = rsp.data.filters || {};
      fillSettings(rsp.data);
      buildFilters(state.meta);
    }).catch(function () { /* 宿主未登录/预览场景静默 */ });
  }

  function fillSettings(config) {
    dom.entryInput.value = config.entry_url || 'https://zlib.ch/';
    dom.dnsSelect.value = config.dns_mode || 'auto';
    dom.timeoutInput.value = config.timeout || 30;
    dom.maxmbInput.value = config.max_mb || 200;
    dom.concurrencyInput.value = config.max_concurrent || 4;
    dom.tagInput.value = config.tag || '';
    dom.rotationSelect.value = config.rotation || 'least_used';
    dom.guestInput.checked = !!config.guest_enabled;
  }

  function saveSettings() {
    var body = {
      entry_url: dom.entryInput.value.trim() || 'https://zlib.ch/',
      dns_mode: dom.dnsSelect.value,
      timeout: parseInt(dom.timeoutInput.value, 10) || 30,
      max_mb: parseInt(dom.maxmbInput.value, 10) || 200,
      max_concurrent: parseInt(dom.concurrencyInput.value, 10) || 4,
      tag: dom.tagInput.value.trim(),
      rotation: dom.rotationSelect.value,
      guest_enabled: dom.guestInput.checked,
    };
    dom.saveBtn.disabled = true;
    postJson('config', body).then(function (rsp) {
      dom.saveBtn.disabled = false;
      if (!rsp || rsp.err !== 'ok') {
        renderError(rsp || { err: 'request_failed' });
        return;
      }
      state.settings = rsp.data;
      fillSettings(rsp.data);
      renderError(null);
      notify(i18n.t('saved'), 'success');
    }).catch(function (err) {
      dom.saveBtn.disabled = false;
      renderError({ err: 'request_failed', msg: String((err && err.message) || err) });
    });
  }

  // ------------------------------------------------------------------ 健康检查

  function doHealth() {
    dom.healthBtn.disabled = true;
    dom.healthStatus.textContent = i18n.t('healthRunning');
    api('health').then(function (rsp) {
      dom.healthBtn.disabled = false;
      if (!rsp || rsp.err !== 'ok' || !rsp.data) {
        dom.healthStatus.textContent = '';
        renderError(rsp || { err: 'request_failed' });
        return;
      }
      var data = rsp.data;
      var sourceHops = data.fallback ? (data.fallback_hops || []) : (data.hops || []);
      dom.healthStatus.textContent = data.fallback
        ? i18n.t('healthFallbackOk', {
          origin: data.final_origin || '?',
          mode: data.eapi ? i18n.t('sourceEapi') : i18n.t('sourceHtml'),
        })
        : i18n.t('healthOk', {
          origin: data.final_origin || '?',
          mode: data.eapi ? i18n.t('sourceEapi') : i18n.t('sourceHtml'),
        });
      var hops = sourceHops.map(function (hop, index) {
        return (index + 1) + '. ' + hop.status + ' ' + hop.url +
          (hop.challenge !== undefined ? ' [' + i18n.t('healthChallenge') + ']' : '');
      });
      var dohLines = (data.doh_providers || []).map(function (item) {
        var result = item.ok
          ? Math.round((item.latency || 0) * 1000) + ' ms'
          : (item.error || 'fail');
        return item.provider + ': ' + result;
      });
      dom.healthDetail.textContent = [
        i18n.t('healthEntry', { entry: data.entry || '' }),
        i18n.t('healthDns', { mode: data.dns_mode || '' }),
        i18n.t('healthLatency', { seconds: data.latency || 0 }),
        dohLines.length
          ? i18n.t('healthDoh') + '\n' + dohLines.join('\n')
          : i18n.t('healthDohIdle'),
        i18n.t('healthHops') + '\n' + hops.join('\n'),
      ].join('\n');
      dom.healthPanel.hidden = false;
      renderError(null);
    }).catch(function (err) {
      dom.healthBtn.disabled = false;
      dom.healthStatus.textContent = '';
      renderError({ err: 'request_failed', msg: String((err && err.message) || err) });
    });
  }

  // ------------------------------------------------------------------ 筛选

  function buildFilters(meta) {
    if (!meta) {
      return;
    }
    dom.langSelect.textContent = '';
    var any = document.createElement('option');
    any.value = '';
    any.textContent = i18n.t('anyLanguage');
    dom.langSelect.appendChild(any);
    (meta.languages || []).forEach(function (lang) {
      var option = document.createElement('option');
      option.value = lang.code;
      option.textContent = lang.label + ' [' + lang.code + ']';
      dom.langSelect.appendChild(option);
    });
    dom.orderSelect.textContent = '';
    (meta.orders || []).forEach(function (order) {
      var option = document.createElement('option');
      option.value = order.value;
      option.textContent = order.label;
      dom.orderSelect.appendChild(option);
    });
    dom.extChecks.textContent = '';
    (meta.extensions || []).forEach(function (ext) {
      var label = document.createElement('label');
      var box = document.createElement('input');
      box.type = 'checkbox';
      box.value = ext;
      label.appendChild(box);
      label.appendChild(document.createTextNode(ext.toUpperCase()));
      dom.extChecks.appendChild(label);
    });
  }

  function collectFilters() {
    return {
      languages: dom.langSelect.value ? [dom.langSelect.value] : [],
      extensions: Array.prototype.slice.call(dom.extChecks.querySelectorAll('input:checked'))
        .map(function (box) { return box.value; }),
      year_from: dom.yearfromInput.value ? parseInt(dom.yearfromInput.value, 10) : '',
      year_to: dom.yeartoInput.value ? parseInt(dom.yeartoInput.value, 10) : '',
      order: dom.orderSelect.value || '',
      exact: dom.exactInput.checked,
    };
  }

  // ------------------------------------------------------------------ 搜索

  function doSearch(page) {
    var q = dom.qInput.value.trim();
    if (!q || state.searching) {
      return;
    }
    state.doneTitle = '';
    hideDone();
    state.q = q;
    state.page = page || 1;
    state.searching = true;
    dom.notice.hidden = true;
    renderError(null);
    renderSearchButton();
    var body = Object.assign({ q: q, page: state.page }, collectFilters());
    postJson('search', body).then(function (rsp) {
      state.searching = false;
      renderSearchButton();
      if (!rsp || rsp.err !== 'ok' || !rsp.data) {
        renderError(rsp || { err: 'request_failed' });
        return;
      }
      state.results = rsp.data.books || [];
      state.source = rsp.data.source || '';
      state.origin = rsp.data.origin || '';
      state.page = rsp.data.page || state.page;
      renderResults(rsp.data);
    }).catch(function (err) {
      state.searching = false;
      renderSearchButton();
      renderError({ err: 'request_failed', msg: String((err && err.message) || err) });
    });
  }

  function renderSearchButton() {
    dom.searchBtn.disabled = state.searching;
    dom.searchBtn.textContent = i18n.t(state.searching ? 'searching' : 'searchBtn');
  }

  function renderResults(data) {
    dom.resultList.textContent = '';
    state.results.forEach(function (item) {
      dom.resultList.appendChild(renderResultItem(item));
    });
    dom.results.hidden = false;
    if (!state.results.length) {
      dom.notice.textContent = i18n.t('noResults');
      dom.notice.hidden = false;
    }
    dom.sourceNote.textContent = state.source
      ? i18n.t('sourceNote', {
        source: state.source === 'eapi' ? i18n.t('sourceEapi') : i18n.t('sourceHtml'),
        origin: state.origin,
      }) : '';
    dom.pageInfo.textContent = i18n.t('pageInfo', { page: state.page });
    dom.prevBtn.disabled = state.page <= 1;
    var totalPages = data && data.total_pages ? data.total_pages : 0;
    dom.nextBtn.disabled = totalPages ? state.page >= totalPages : !state.results.length;
    // 搜索会清空旧结果行；活动任务若不在新结果里，把进度节点收回全局面板。
    Object.keys(state.jobs).forEach(function (jobId) {
      var job = state.jobs[jobId];
      if (jobIsActive(job) && job.node &&
          !dom.resultList.contains(job.node) &&
          job.node.parentNode !== dom.activeJobList) {
        dom.activeJobList.appendChild(job.node);
      }
    });
    refreshActiveJobs();
  }

  function renderResultItem(item) {
    var wrap = document.createElement('div');
    wrap.className = 'result-item';
    wrap.setAttribute('data-book-token', item.book_token);

    if (item.cover) {
      var img = document.createElement('img');
      img.className = 'result-cover';
      img.src = item.cover;
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      wrap.appendChild(img);
    }

    var chip = document.createElement('span');
    chip.className = 'ext-chip';
    chip.textContent = (item.extension || '?').toUpperCase();
    wrap.appendChild(chip);

    var text = document.createElement('div');
    text.className = 'result-text';
    var title = document.createElement('div');
    title.className = 'result-title';
    title.textContent = item.title || i18n.t('untitled');
    text.appendChild(title);
    var sub = document.createElement('div');
    sub.className = 'result-sub';
    sub.textContent = [item.author, item.year, item.publisher, item.language, item.size]
      .filter(Boolean).join(' · ');
    text.appendChild(sub);
    wrap.appendChild(text);

    var actions = document.createElement('div');
    actions.className = 'result-actions';
    var button = document.createElement('button');
    button.className = 'mb-btn';
    button.type = 'button';
    button.setAttribute('data-action', 'download');
    button.textContent = i18n.t('downloadBtn');
    actions.appendChild(button);
    wrap.appendChild(actions);

    var job = state.jobs[state.jobByToken[item.book_token]];
    if (jobIsActive(job)) {
      button.disabled = true;
    }
    if (job) {
      wrap.appendChild(job.node || createJobProgress(job));
      renderJob(job);
    }
    return wrap;
  }

  // ------------------------------------------------------------------ 下载

  function findResultRow(token) {
    if (!token) {
      return null;
    }
    return dom.resultList.querySelector(
      '.result-item[data-book-token="' + token + '"]');
  }

  function createJobProgress(job) {
    var node = document.createElement('div');
    node.className = 'row-progress';
    node.setAttribute('data-job-id', job.job_id);
    var title = document.createElement('div');
    title.className = 'job-title';
    title.textContent = job.current || '';
    var barWrap = document.createElement('div');
    barWrap.className = 'mb-progress-linear mb-progress-linear--indeterminate';
    var bar = document.createElement('div');
    bar.className = 'mb-progress-linear__bar';
    barWrap.appendChild(bar);
    var text = document.createElement('p');
    text.className = 'hint';
    var cancel = document.createElement('button');
    cancel.className = 'mb-btn mb-btn--secondary small-btn';
    cancel.type = 'button';
    cancel.textContent = i18n.t('cancelBtn');
    cancel.addEventListener('click', function () {
      cancelJob(job.job_id);
    });
    node.appendChild(title);
    node.appendChild(barWrap);
    node.appendChild(text);
    node.appendChild(cancel);
    job.node = node;
    job.parts = { title: title, barWrap: barWrap, bar: bar, text: text,
                  cancel: cancel };
    return node;
  }

  function refreshActiveJobs() {
    if (!dom.activeJobs) {
      return;
    }
    if (!anyJobActive()) {
      dom.activeJobList.textContent = '';
      dom.activeJobs.hidden = true;
      return;
    }
    dom.activeJobs.hidden = !dom.activeJobList.children.length;
  }

  function mountProgress(job, row) {
    row = row || findResultRow(job.book_token);
    var node = job.node || createJobProgress(job);
    if (row) {
      row.appendChild(node);
    } else if (jobIsActive(job)) {
      dom.activeJobList.appendChild(node);
    } else {
      return;
    }
    renderJob(job);
    refreshActiveJobs();
  }

  function hideDone() {
    dom.done.hidden = true;
    if (state.doneTimer) {
      clearTimeout(state.doneTimer);
      state.doneTimer = null;
    }
  }

  function showDone() {
    dom.done.hidden = false;
    if (state.doneTimer) {
      clearTimeout(state.doneTimer);
    }
    state.doneTimer = setTimeout(hideDone, 8000);
  }

  function fmtBytes(n) {
    if (typeof n !== 'number' || n <= 0) {
      return '';
    }
    if (n >= 1024 * 1024 * 1024) {
      return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    }
    if (n >= 1024 * 1024) {
      return (n / (1024 * 1024)).toFixed(1) + ' MB';
    }
    return Math.round(n / 1024) + ' KB';
  }

  function renderJob(job) {
    if (!job || !job.parts) {
      return;
    }
    var parts = job.parts;
    if (parts.title) {
      parts.title.textContent = job.current || '';
    }
    var active = jobIsActive(job);
    var percent = typeof job.progress === 'number' ? job.progress : 0;
    percent = Math.max(0, Math.min(100, Math.round(percent)));
    if (!active && (job.status === 'failed' || job.status === 'cancelled')) {
      parts.barWrap.classList.remove('mb-progress-linear--indeterminate');
      parts.bar.style.width = '100%';
      parts.text.className = 'hint job-error';
      parts.text.textContent = errorText({
        err: job.error || (job.status === 'cancelled' ? 'cancelled' : 'task.failed'),
        msg: job.detail || '',
      });
      parts.cancel.hidden = true;
      return;
    }
    if (!active && job.status === 'completed') {
      percent = 100;
    }
    if (job.status === 'queued') {
      parts.text.className = 'hint';
      parts.text.textContent = i18n.t('queueText', {
        position: job.queue_position || '?',
      });
      parts.cancel.hidden = false;
      parts.cancel.textContent = i18n.t('cancelBtn');
      parts.barWrap.classList.add('mb-progress-linear--indeterminate');
      parts.bar.style.width = '';
      return;
    }
    var stageKey = {
      prepare: 'stagePrepare', downloading: 'stageDownloading',
      importing: 'stageImporting', done: 'stageDone',
    }[job.stage] || 'stagePrepare';
    var extra = '';
    if (job.stage === 'downloading' && job.downloaded) {
      extra = ' (' + fmtBytes(job.downloaded) +
        (job.total ? ' / ' + fmtBytes(job.total) : '') + ')';
    }
    parts.text.className = 'hint';
    parts.text.textContent = i18n.t('progressText', {
      percent: percent,
      stage: i18n.t(stageKey),
      extra: extra,
      account: job.account ? ' · ' + job.account : '',
    });
    parts.cancel.hidden = !active;
    parts.cancel.textContent = i18n.t('cancelBtn');
    if (active && (job.stage === 'prepare' || !percent)) {
      parts.barWrap.classList.add('mb-progress-linear--indeterminate');
      parts.bar.style.width = '';
    } else {
      parts.barWrap.classList.remove('mb-progress-linear--indeterminate');
      parts.bar.style.width = percent + '%';
    }
  }

  function enableRowButton(token) {
    var row = findResultRow(token);
    var button = row && row.querySelector('button[data-action="download"]');
    if (button) {
      button.disabled = false;
    }
  }

  function forgetTerminalJob(token) {
    var jobId = state.jobByToken[token];
    var job = jobId ? state.jobs[jobId] : null;
    if (!job || jobIsActive(job)) {
      return;
    }
    if (job.node && job.node.parentNode) {
      job.node.parentNode.removeChild(job.node);
    }
    delete state.jobs[jobId];
    delete state.jobByToken[token];
  }

  function handleTerminalJob(job, previousStatus) {
    if (job.notified) {
      return;
    }
    if (job.status !== 'completed' && job.status !== 'failed' &&
        job.status !== 'cancelled') {
      return;
    }
    if (previousStatus !== 'running' && previousStatus !== 'starting'
        && previousStatus !== 'queued') {
      return;
    }
    job.notified = true;
    enableRowButton(job.book_token);
    if (job.status === 'completed') {
      renderError(null);
      state.doneTitle = job.current || '';
      updateDoneText();
      if (job.book_id) {
        dom.openBook.href = '/book/' + job.book_id;
        dom.openBook.hidden = false;
      } else {
        dom.openBook.hidden = true;
      }
      showDone();
      notify(i18n.t('doneMsg', { title: state.doneTitle }), 'success');
      loadAccounts();
      dropOrphanProgress(job);
      return;
    }
    var failure = {
      err: job.error || (job.status === 'cancelled' ? 'cancelled' : 'task.failed'),
      msg: job.detail || '',
    };
    renderError(failure);
    notify(errorText(failure), job.status === 'cancelled' ? 'warning' : 'error');
    if (job.status === 'failed') {
      loadAccounts();
    }
    dropOrphanProgress(job);
  }

  function dropOrphanProgress(job) {
    if (job.node && job.node.parentNode === dom.activeJobList) {
      dom.activeJobList.removeChild(job.node);
      job.node = null;
    }
    refreshActiveJobs();
  }

  function updateJob(raw) {
    if (!raw || !raw.job_id) {
      return;
    }
    var job = state.jobs[raw.job_id];
    if (!job && !jobIsActive(raw)) {
      // 后端会短暂保留已结束任务供多页签/重连查询；本页没跟踪过的旧任务
      // 不再回放，也不要把已清理的旧进度节点重新挂回搜索结果。
      return;
    }
    var previousStatus = job ? job.status : null;
    if (!job) {
      job = { job_id: raw.job_id, book_token: raw.book_token, node: null };
      state.jobs[raw.job_id] = job;
    }
    Object.assign(job, raw);
    job.job_id = raw.job_id;
    job.book_token = raw.book_token || job.book_token;
    job.missingPolls = 0;
    if (job.book_token) {
      state.jobByToken[job.book_token] = job.job_id;
    }
    var row = findResultRow(job.book_token);
    if (row) {
      mountProgress(job, row);
      var button = row.querySelector('button[data-action="download"]');
      if (button) {
        button.disabled = jobIsActive(job);
      }
    } else if (jobIsActive(job)) {
      mountProgress(job, null);
    } else if (job.node) {
      renderJob(job);
    }
    handleTerminalJob(job, previousStatus);
    refreshActiveJobs();
  }

  function onDownload(token, row, button) {
    if (activeJobForToken(token)) {
      return;
    }
    renderError(null);
    state.doneTitle = '';
    hideDone();
    dom.openBook.hidden = true;
    forgetTerminalJob(token);
    if (button) {
      button.disabled = true;
    }
    postJson('download', { book_token: token }).then(function (rsp) {
      if (!rsp || rsp.err !== 'ok') {
        if (button) {
          button.disabled = false;
        }
        renderError(rsp || { err: 'request_failed' });
        return;
      }
      var titleEl = row && row.querySelector('.result-title');
      var jobId = (rsp.data && rsp.data.job_id) || token;
      var job = state.jobs[jobId];
      if (!job) {
        var queued = !!(rsp.data && rsp.data.queued);
        job = {
          job_id: jobId,
          book_token: token,
          status: queued ? 'queued' : 'starting',
          stage: queued ? 'queued' : 'prepare',
          progress: 0,
          current: titleEl ? titleEl.textContent : '',
        };
        state.jobs[jobId] = job;
      } else {
        // progress 轮询可能先于 download 响应看到这个任务并已挂好进度节点；
        // 这里只能合并，不能整对象替换，否则 node/parts 会丢。
        job.book_token = token;
        if (!job.current) {
          job.current = titleEl ? titleEl.textContent : '';
        }
      }
      state.jobByToken[token] = jobId;
      mountProgress(job, row);
      renderJob(job);
      ensurePolling();
    }).catch(function (err) {
      if (button) {
        button.disabled = false;
      }
      renderError({ err: 'request_failed', msg: String((err && err.message) || err) });
    });
  }

  function cancelJob(jobId) {
    postJson('cancel', { job_id: jobId }).then(function (rsp) {
      if (rsp && rsp.err !== 'ok') {
        renderError(rsp);
        return;
      }
      notify(i18n.t('cancelSent'), 'info');
    }).catch(function () { /* 下一次轮询会反映状态 */ });
  }

  function updateDoneText() {
    var title = state.doneTitle || '';
    dom.doneText.textContent = title ? i18n.t('doneMsg', { title: title }) : '';
    dom.openBook.textContent = title || i18n.t('openBook');
    dom.openBook.title = i18n.t('openBook');
  }

  function handleProgress(rsp, initial) {
    if (!rsp || !rsp.data) {
      return;
    }
    var jobs = rsp.data.jobs || [];
    var received = {};
    jobs.forEach(function (raw) {
      if (initial && !jobIsActive(raw)) {
        return;
      }
      received[raw.job_id] = true;
      updateJob(raw);
    });
    // 后端会清理旧的终态记录；本页也要移除对应节点，避免幽灵任务一直轮询。
    Object.keys(state.jobs).forEach(function (jobId) {
      var job = state.jobs[jobId];
      if (received[jobId]) {
        return;
      }
      job.missingPolls = (job.missingPolls || 0) + 1;
      if (jobIsActive(job) && job.missingPolls < 2) {
        // 单次轮询缺失可能是乱序响应；连续两次仍缺失才判定任务丢失。
        return;
      }
      if (jobIsActive(job)) {
        var previous = job.status;
        job.status = 'failed';
        job.error = 'task.failed';
        job.detail = '';
        handleTerminalJob(job, previous);
      }
      if (job.node && job.node.parentNode) {
        job.node.parentNode.removeChild(job.node);
      }
      delete state.jobs[jobId];
      if (job.book_token && state.jobByToken[job.book_token] === jobId) {
        delete state.jobByToken[job.book_token];
      }
    });
    refreshActiveJobs();
    if (anyJobActive()) {
      ensurePolling();
    } else {
      stopPolling();
    }
  }

  function pollOnce() {
    api('progress').then(function (rsp) {
      handleProgress(rsp, false);
    }).catch(function () { /* 瞬时错误不停表 */ });
  }

  function ensurePolling() {
    if (state.pollTimer) {
      return;
    }
    state.pollTimer = setInterval(pollOnce, POLL_MS);
    pollOnce();
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  // ------------------------------------------------------------------ 账号

  function loadAccounts(refreshQuotas) {
    if (state.loadingAccounts) {
      return Promise.resolve();
    }
    state.loadingAccounts = true;
    return api('accounts').then(function (rsp) {
      state.loadingAccounts = false;
      if (!rsp || rsp.err !== 'ok' || !rsp.data) {
        if (refreshQuotas) {
          setAccountQuotaStatus(i18n.t('quotaRefreshFailed'), true);
        }
        return;
      }
      state.accounts = rsp.data.accounts || [];
      state.accountsLoaded = true;
      if (!state.accounts.length) {
        setAccountQuotaStatus('', false);
      }
      renderAccounts();
      var hasEnabled = state.accounts.some(function (account) {
        return account.enabled;
      });
      if (!hasEnabled) {
        setAccountQuotaStatus('', false);
      } else if (refreshQuotas) {
        refreshAccountQuotas();
      }
    }).catch(function () {
      state.loadingAccounts = false;
      if (!state.accounts.length) {
        state.accountsLoaded = false;
      }
      if (refreshQuotas) {
        setAccountQuotaStatus(i18n.t('quotaRefreshFailed'), true);
      }
    });
  }

  function setAccountQuotaStatus(message, isError) {
    dom.accountQuotaStatus.textContent = message || '';
    dom.accountQuotaStatus.hidden = !message;
    dom.accountQuotaStatus.classList.toggle('job-error', !!isError);
  }

  function refreshAccountQuotas() {
    if (state.refreshingAccounts) {
      return;
    }
    if (!state.accounts.length) {
      if (!state.accountsLoaded && !state.loadingAccounts) {
        loadAccounts(true);
      }
      return;
    }
    state.refreshingAccounts = true;
    dom.accountsRefresh.disabled = true;
    setAccountQuotaStatus(i18n.t('refreshingQuota'), false);
    postJson('accounts', {
      action: 'refresh',
    }).then(function (rsp) {
      state.refreshingAccounts = false;
      dom.accountsRefresh.disabled = false;
      if (!rsp || rsp.err !== 'ok') {
        setAccountQuotaStatus(i18n.t('quotaRefreshFailed'), true);
        return;
      }
      state.accounts = (rsp.data && rsp.data.accounts) || state.accounts;
      renderAccounts();
      var attempted = Number(rsp.data && rsp.data.attempted) || 0;
      var failed = Number(rsp.data && rsp.data.failed) || 0;
      if (failed) {
        setAccountQuotaStatus(i18n.t(
          failed >= attempted ? 'quotaRefreshFailed' : 'quotaRefreshPartial',
          { failed: failed, attempted: attempted }), true);
      } else {
        setAccountQuotaStatus('', false);
      }
    }).catch(function () {
      state.refreshingAccounts = false;
      dom.accountsRefresh.disabled = false;
      setAccountQuotaStatus(i18n.t('quotaRefreshFailed'), true);
    });
  }

  function accountStatusText(account) {
    var key = 'accountStatus' + account.status.charAt(0).toUpperCase() +
      account.status.slice(1);
    var text = i18n.t(key);
    return text === key ? account.status : text;
  }

  function quotaText(account) {
    var hasQuota = account.quota_today !== null &&
      account.quota_limit !== null &&
      account.quota_today !== undefined &&
      account.quota_limit !== undefined;
    if (account.status === 'exhausted' && hasQuota) {
      return i18n.t('quotaText', {
        today: account.quota_today,
        limit: account.quota_limit,
        remaining: 0,
      });
    }
    if (account.quota_stale || account.status === 'invalid' || !hasQuota) {
      return i18n.t('quotaUnknown');
    }
    return i18n.t('quotaText', {
      today: account.quota_today,
      limit: account.quota_limit,
      remaining: account.remaining,
    });
  }

  function renderAccountQuotaSummary() {
    var enabled = state.accounts.filter(function (account) {
      return account.enabled;
    });
    if (!enabled.length) {
      dom.accountQuotaValue.textContent = '';
      dom.accountQuotaFill.style.width = '0%';
      dom.accountQuotaBar.hidden = true;
      dom.accountQuotaBar.removeAttribute('aria-valuenow');
      dom.accountQuotaSummary.hidden = true;
      return;
    }
    var totalLimit = 0;
    var totalRemaining = 0;
    var unknown = 0;
    var known = false;
    enabled.forEach(function (account) {
      var hasQuota = account.quota_today !== null &&
        account.quota_limit !== null &&
        account.quota_today !== undefined &&
        account.quota_limit !== undefined;
      var today = hasQuota ? Number(account.quota_today) : NaN;
      var limit = hasQuota ? Number(account.quota_limit) : NaN;
      var validQuota = isFinite(today) && isFinite(limit) && limit > 0;
      // exhausted 是明确的“剩余 0”，即使额度已 stale 也按 0/上限计入。
      if (account.status === 'exhausted') {
        if (!validQuota) {
          unknown += 1;
          return;
        }
        known = true;
        totalLimit += limit;
        return;
      }
      // invalid/stale 的额度是旧值，不能当作当前可用额度。
      if (account.status === 'invalid' || account.quota_stale) {
        unknown += 1;
        return;
      }
      if (!validQuota) {
        unknown += 1;
        return;
      }
      known = true;
      totalLimit += limit;
      totalRemaining += Math.max(0, limit - today);
    });
    dom.accountQuotaSummary.hidden = false;
    dom.accountQuotaBar.hidden = !known;
    var percent = 0;
    if (known) {
      percent = totalLimit > 0
        ? Math.min(100, Math.round(totalRemaining / totalLimit * 100))
        : 0;
      var value = i18n.t('totalQuotaValue', {
        remaining: totalRemaining,
        limit: totalLimit,
      });
      if (unknown) {
        value += i18n.t('totalQuotaUnknownCount', { count: unknown });
      }
      dom.accountQuotaValue.textContent = value;
      dom.accountQuotaBar.setAttribute('aria-valuenow', String(percent));
    } else {
      dom.accountQuotaValue.textContent = i18n.t('quotaUnknown');
      dom.accountQuotaBar.removeAttribute('aria-valuenow');
    }
    dom.accountQuotaFill.style.width = percent + '%';
  }

  function findAccountById(id) {
    return state.accounts.filter(function (item) { return item.id === id; })[0] || null;
  }

  function renderAccounts() {
    if (state.editingAccountId && !findAccountById(state.editingAccountId)) {
      closeCredentialsEditor();
    }
    renderUploadAccountSelector();
    dom.accountList.textContent = '';
    if (!state.accounts.length) {
      var empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = i18n.t('noAccounts');
      dom.accountList.appendChild(empty);
    } else {
      var table = document.createElement('table');
      table.className = 'account-table';
      var thead = document.createElement('thead');
      var head = document.createElement('tr');
      ['accountNameLabel', 'statusLabel', 'quotaLabel', 'lastUsedLabel', 'actionsLabel']
        .forEach(function (key) {
          var th = document.createElement('th');
          th.textContent = i18n.t(key);
          head.appendChild(th);
        });
      thead.appendChild(head);
      table.appendChild(thead);
      var tbody = document.createElement('tbody');
      state.accounts.forEach(function (account) {
        var row = document.createElement('tr');
        row.setAttribute('data-account-id', account.id);
        var name = document.createElement('td');
        name.setAttribute('data-label', i18n.t('accountNameLabel'));
        var strong = document.createElement('div');
        strong.textContent = account.label || account.id;
        name.appendChild(strong);
        if (account.email) {
          var email = document.createElement('div');
          email.className = 'hint';
          email.textContent = account.email;
          name.appendChild(email);
        }
        if (account.auto_renew) {
          var autoRenew = document.createElement('div');
          autoRenew.className = 'hint';
          autoRenew.textContent = i18n.t('autoRenewOn');
          name.appendChild(autoRenew);
        }
        row.appendChild(name);
        var status = document.createElement('td');
        status.setAttribute('data-label', i18n.t('statusLabel'));
        var badge = document.createElement('span');
        badge.className = 'status-badge status-' + account.status;
        badge.textContent = accountStatusText(account);
        status.appendChild(badge);
        if (account.last_error) {
          var errorTextEl = document.createElement('div');
          errorTextEl.className = 'hint';
          errorTextEl.textContent = account.last_error;
          status.appendChild(errorTextEl);
        }
        row.appendChild(status);
        var quota = document.createElement('td');
        quota.setAttribute('data-label', i18n.t('quotaLabel'));
        quota.textContent = quotaText(account);
        row.appendChild(quota);
        var last = document.createElement('td');
        last.setAttribute('data-label', i18n.t('lastUsedLabel'));
        last.textContent = account.last_used ? formatTime(account.last_used) : '—';
        row.appendChild(last);
        var actions = document.createElement('td');
        actions.setAttribute('data-label', i18n.t('actionsLabel'));
        actions.appendChild(accountButton('test', account.id, 'testBtn'));
        actions.appendChild(accountButton('credentials', account.id,
          'updateLoginBtn'));
        actions.appendChild(accountButton('toggle', account.id,
          account.enabled ? 'disableBtn' : 'enableBtn'));
        actions.appendChild(accountButton('delete', account.id, 'deleteBtn'));
        row.appendChild(actions);
        tbody.appendChild(row);
      });
      table.appendChild(tbody);
      dom.accountList.appendChild(table);
    }
    renderAccountQuotaSummary();
    if (state.editingAccountId) {
      var editing = findAccountById(state.editingAccountId);
      if (editing) {
        dom.accountEditTarget.textContent = i18n.t('updateLoginTarget', {
          name: editing.label || editing.id,
        });
      }
    }
  }

  function accountButton(action, id, labelKey) {
    var button = document.createElement('button');
    button.className = 'mb-btn mb-btn--secondary small-btn';
    button.type = 'button';
    button.setAttribute('data-account-action', action);
    button.setAttribute('data-account-id', id);
    button.textContent = i18n.t(labelKey);
    return button;
  }

  function formatTime(timestamp) {
    try {
      return new Date(timestamp * 1000).toLocaleString();
    } catch (err) {
      return String(timestamp);
    }
  }

  function clearCredentialInputs() {
    dom.accountEditEmail.value = '';
    dom.accountEditPassword.value = '';
  }

  function closeCredentialsEditor() {
    state.editingAccountId = '';
    state.savingCredentials = false;
    dom.accountCredentialsEditor.hidden = true;
    dom.accountEditSave.disabled = false;
    dom.accountEditCancel.disabled = false;
    dom.accountEditNotice.textContent = '';
    clearCredentialInputs();
  }

  function openCredentialsEditor(id) {
    if (state.savingCredentials) {
      return;
    }
    var account = findAccountById(id);
    if (!account) {
      return;
    }
    state.editingAccountId = id;
    state.savingCredentials = false;
    dom.accountEditTarget.textContent = i18n.t('updateLoginTarget', {
      name: account.label || account.id,
    });
    dom.accountEditNotice.textContent = '';
    dom.accountEditSave.disabled = false;
    dom.accountEditCancel.disabled = false;
    clearCredentialInputs();
    dom.accountEditEmail.placeholder = account.email || '';
    dom.accountCredentialsEditor.hidden = false;
    if (dom.accountCredentialsEditor.scrollIntoView) {
      dom.accountCredentialsEditor.scrollIntoView({ block: 'nearest' });
    }
    dom.accountEditEmail.focus();
  }

  function saveAccountCredentials() {
    var id = state.editingAccountId;
    if (!id || state.savingCredentials) {
      return;
    }
    var email = dom.accountEditEmail.value.trim();
    var password = dom.accountEditPassword.value;
    if (!email || !password) {
      dom.accountEditNotice.textContent = i18n.t('needCredentials');
      return;
    }
    var body = {
      action: 'update_login',
      id: id,
      email: email,
      password: password,
    };
    state.savingCredentials = true;
    dom.accountEditSave.disabled = true;
    dom.accountEditCancel.disabled = true;
    dom.accountEditNotice.textContent = i18n.t('accountLoginSaving');
    postJson('accounts', body).then(function (rsp) {
      state.savingCredentials = false;
      dom.accountEditSave.disabled = false;
      dom.accountEditCancel.disabled = false;
      if (!rsp || rsp.err !== 'ok') {
        dom.accountEditNotice.textContent = errorText(
          rsp || { err: 'request_failed' });
        return;
      }
      state.accounts = (rsp.data && rsp.data.accounts) || state.accounts;
      state.accountsLoaded = true;
      closeCredentialsEditor();
      renderAccounts();
      setAccountQuotaStatus('', false);
      dom.accountNotice.textContent = i18n.t('accountLoginUpdated');
      notify(i18n.t('accountLoginUpdated'), 'success');
    }).catch(function (err) {
      state.savingCredentials = false;
      dom.accountEditSave.disabled = false;
      dom.accountEditCancel.disabled = false;
      dom.accountEditNotice.textContent = errorText({
        err: 'request_failed', msg: String((err && err.message) || err),
      });
    });
  }

  function submitAccountAction(body, action) {
    postJson('accounts', body).then(function (rsp) {
      if (!rsp || rsp.err !== 'ok') {
        dom.accountNotice.textContent = errorText(rsp || { err: 'request_failed' });
        return;
      }
      state.accounts = (rsp.data && rsp.data.accounts) || state.accounts;
      state.accountsLoaded = true;
      renderAccounts();
      setAccountQuotaStatus('', false);
      var testedStale = action === 'test' && rsp.data && rsp.data.account &&
        rsp.data.account.quota_stale;
      dom.accountNotice.textContent = testedStale
        ? i18n.t('accountTestedStale')
        : (action === 'test' ? i18n.t('accountTested')
                             : i18n.t('accountSaved'));
    }).catch(function (err) {
      dom.accountNotice.textContent = errorText({
        err: 'request_failed', msg: String((err && err.message) || err),
      });
    });
  }

  function onAccountAction(action, id) {
    if (action === 'credentials') {
      openCredentialsEditor(id);
      return;
    }
    var body = { id: id };
    if (action === 'test') {
      body.action = 'test';
    } else if (action === 'toggle') {
      var account = state.accounts.filter(function (item) { return item.id === id; })[0];
      body.action = 'update';
      body.enabled = !(account && account.enabled);
    } else if (action === 'delete') {
      hostConfirm({ message: i18n.t('confirmDelete') }).then(function (confirmed) {
        if (!confirmed) {
          return;
        }
        body.action = 'delete';
        submitAccountAction(body, action);
      });
      return;
    }
    submitAccountAction(body, action);
  }

  // ------------------------------------------------------------------ 页面切换

  function switchTab(name) {
    var tab = name === 'upload' ? 'upload' : 'download';
    state.activeTab = tab;
    dom.pageDownload.hidden = tab !== 'download';
    dom.pageUpload.hidden = tab !== 'upload';
    dom.tabDownload.className = tab === 'download'
      ? 'mb-btn page-tab is-active' : 'mb-btn mb-btn--secondary page-tab';
    dom.tabUpload.className = tab === 'upload'
      ? 'mb-btn page-tab is-active' : 'mb-btn mb-btn--secondary page-tab';
    dom.tabDownload.setAttribute('aria-selected', tab === 'download' ? 'true' : 'false');
    dom.tabUpload.setAttribute('aria-selected', tab === 'upload' ? 'true' : 'false');
    if (tab === 'upload') {
      renderUploadAccountSelector();
      if (!state.boxLoaded && !state.boxLoading) {
        loadBox();
      }
    }
  }

  function uploadableAccounts() {
    return (state.accounts || []).filter(function (account) {
      return account.enabled !== false && account.remix_userid
        && account.remix_userkey;
    });
  }

  function renderUploadAccountSelector() {
    if (!dom.uploadAccountSelect) {
      return;
    }
    var accounts = uploadableAccounts();
    var current = state.uploadAccountId;
    var previous = current;
    var exists = accounts.some(function (account) {
      return account.id === current;
    });
    if (!exists) {
      current = accounts.length ? accounts[0].id : '';
      state.uploadAccountId = current;
    }
    if (previous !== state.uploadAccountId && state.activeTab === 'upload'
        && state.boxLoaded && !state.boxLoading) {
      loadBox();
    }
    dom.uploadAccountSelect.textContent = '';
    if (!accounts.length) {
      var none = document.createElement('option');
      none.value = '';
      none.textContent = i18n.t('uploadAccountNone');
      dom.uploadAccountSelect.appendChild(none);
      dom.uploadAccountSelect.disabled = true;
      return;
    }
    dom.uploadAccountSelect.disabled = false;
    accounts.forEach(function (account) {
      var option = document.createElement('option');
      option.value = account.id;
      var label = account.label || account.id;
      if (account.email) {
        label += ' · ' + account.email;
      }
      option.textContent = label;
      dom.uploadAccountSelect.appendChild(option);
    });
    dom.uploadAccountSelect.value = current;
  }

  // ------------------------------------------------------------------ 上传到 Z-Library

  function showUploadMessage(message, isError) {
    dom.uploadNotice.hidden = isError || !message;
    dom.uploadNotice.textContent = isError ? '' : (message || '');
    dom.uploadError.hidden = !isError || !message;
    dom.uploadError.textContent = isError ? (message || '') : '';
  }

  function replaceUploadDraft(draft) {
    if (!draft) {
      return;
    }
    var found = false;
    state.uploadDrafts = (state.uploadDrafts || []).map(function (item) {
      if (item.token === draft.token) {
        found = true;
        return draft;
      }
      return item;
    });
    if (!found) {
      state.uploadDrafts.push(draft);
    }
    renderUploadDrafts();
  }

  function removeUploadDraft(token) {
    state.uploadDrafts = (state.uploadDrafts || []).filter(function (item) {
      return item.token !== token;
    });
    renderUploadDrafts();
  }

  function renderLibrarySearchButton() {
    if (!dom.librarySearchBtn) {
      return;
    }
    dom.librarySearchBtn.disabled = state.librarySearching;
    dom.librarySearchBtn.textContent = i18n.t(
      state.librarySearching ? 'uploadSearching' : 'uploadSearchBtn');
  }

  function renderLibraryPagination() {
    if (!dom.libraryPages) {
      return;
    }
    var totalPages = state.libraryTotalPages || 0;
    if (!state.libraryLoaded || totalPages <= 1) {
      dom.libraryPages.hidden = true;
      return;
    }
    dom.libraryPages.hidden = false;
    dom.libraryPageInfo.textContent = i18n.t('uploadPageInfo', {
      page: state.libraryPage,
      total: totalPages,
    });
    dom.libraryPrevBtn.disabled = state.librarySearching || state.libraryPage <= 1;
    dom.libraryNextBtn.disabled = state.librarySearching
      || state.libraryPage >= totalPages;
  }

  function renderLibraryResults() {
    if (!dom.libraryResultList) {
      return;
    }
    dom.libraryResultList.textContent = '';
    var books = state.libraryBooks || [];
    if (!state.libraryLoaded) {
      dom.libraryResults.hidden = true;
      dom.libraryNote.textContent = '';
      renderLibraryPagination();
      return;
    }
    dom.libraryResults.hidden = false;
    if (!books.length) {
      dom.libraryNote.textContent = i18n.t('uploadSearchEmpty');
      renderLibraryPagination();
      return;
    }
    dom.libraryNote.textContent = i18n.t('uploadSearchNote', {
      count: state.libraryTotalItems || books.length,
    });
    books.forEach(function (book) {
      var row = document.createElement('div');
      row.className = 'library-item';
      row.setAttribute('data-book-id', book.id);
      var main = document.createElement('div');
      main.className = 'library-main';
      if (book.cover) {
        var img = document.createElement('img');
        img.className = 'library-cover';
        img.src = book.cover;
        img.alt = '';
        main.appendChild(img);
      }
      var text = document.createElement('div');
      text.className = 'library-text';
      var title = document.createElement('div');
      title.className = 'library-title';
      title.textContent = book.title || i18n.t('untitled');
      text.appendChild(title);
      var parts = [];
      if (book.author) {
        parts.push(book.author);
      }
      if (book.publisher) {
        parts.push(book.publisher);
      }
      if (book.series) {
        parts.push(book.series);
      }
      if (book.isbn) {
        parts.push('ISBN ' + book.isbn);
      }
      if (book.formats && book.formats.length) {
        parts.push(book.formats.join(' / ').toUpperCase());
      }
      var sub = document.createElement('div');
      sub.className = 'library-sub';
      sub.textContent = parts.join(' · ');
      text.appendChild(sub);
      main.appendChild(text);
      row.appendChild(main);

      var actions = document.createElement('div');
      actions.className = 'library-actions';
      var select = document.createElement('select');
      select.className = 'mb-input';
      (book.upload_formats || []).forEach(function (fmt) {
        var option = document.createElement('option');
        option.value = fmt;
        option.textContent = fmt.toUpperCase();
        select.appendChild(option);
      });
      var button = document.createElement('button');
      button.className = 'mb-btn';
      button.type = 'button';
      button.textContent = i18n.t('uploadSelectBtn');
      button.addEventListener('click', function () {
        uploadLibraryBook(book, select.value, button);
      });
      actions.appendChild(select);
      actions.appendChild(button);
      row.appendChild(actions);
      dom.libraryResultList.appendChild(row);
    });
    renderLibraryPagination();
  }

  function fetchLibraryPage(query, page) {
    if (state.librarySearching) {
      return;
    }
    var targetPage = Math.max(1, parseInt(page, 10) || 1);
    state.librarySearching = true;
    renderLibrarySearchButton();
    showUploadMessage('', false);
    postJson('upload', {
      action: 'search', q: query, page: targetPage, limit: 20,
    }).then(function (rsp) {
      state.librarySearching = false;
      renderLibrarySearchButton();
      if (!rsp || rsp.err !== 'ok' || !rsp.data) {
        showUploadMessage(errorText(rsp || { err: 'request_failed' }), true);
        renderLibraryPagination();
        return;
      }
      state.libraryBooks = rsp.data.books || [];
      state.libraryLoaded = true;
      state.libraryPage = rsp.data.page || targetPage;
      state.libraryTotalPages = rsp.data.total_pages || 0;
      state.libraryTotalItems = rsp.data.total_items || 0;
      renderLibraryResults();
    }).catch(function (err) {
      state.librarySearching = false;
      renderLibrarySearchButton();
      showUploadMessage(errorText({
        err: 'request_failed', msg: String((err && err.message) || err),
      }), true);
      renderLibraryPagination();
    });
  }

  function searchLibrary() {
    if (state.librarySearching) {
      return;
    }
    state.libraryQuery = dom.libraryQ.value.trim();
    fetchLibraryPage(state.libraryQuery, 1);
  }

  function uploadLibraryBook(book, format, button) {
    button.disabled = true;
    showUploadMessage(i18n.t('uploadCreating'), false);
    var body = { action: 'create', book_id: book.id, format: format || '' };
    if (state.uploadAccountId) {
      body.account_id = state.uploadAccountId;
    }
    postJson('upload', body).then(function (rsp) {
      button.disabled = false;
      if (!rsp || rsp.err !== 'ok' || !rsp.data) {
        showUploadMessage(errorText(rsp || { err: 'request_failed' }), true);
        return;
      }
      replaceUploadDraft(rsp.data.draft);
      showUploadMessage(i18n.t('uploadCreated'), false);
      notify(i18n.t('uploadCreated'), 'success');
      reloadBoxIfLoaded();
    }).catch(function (err) {
      button.disabled = false;
      showUploadMessage(errorText({
        err: 'request_failed', msg: String((err && err.message) || err),
      }), true);
    });
  }

  function uploadDraftSave(card, button) {
    var body = { action: 'save', token: card.getAttribute('data-upload-token') };
    Array.prototype.forEach.call(
      card.querySelectorAll('[data-upload-field]'),
      function (input) {
        var name = input.getAttribute('data-upload-field');
        body[name] = name === 'adult' ? input.checked : input.value;
      });
    if (!String(body.title || '').trim() || !String(body.author || '').trim()) {
      showUploadMessage(i18n.t('uploadNeedTitleAuthor'), true);
      return;
    }
    button.disabled = true;
    postJson('upload', body).then(function (rsp) {
      button.disabled = false;
      if (!rsp || rsp.err !== 'ok' || !rsp.data) {
        showUploadMessage(errorText(rsp || { err: 'request_failed' }), true);
        return;
      }
      replaceUploadDraft(rsp.data.draft);
      showUploadMessage(i18n.t('uploadSaved'), false);
    }).catch(function (err) {
      button.disabled = false;
      showUploadMessage(errorText({
        err: 'request_failed', msg: String((err && err.message) || err),
      }), true);
    });
  }

  function uploadDraftDiscard(card, button) {
    hostConfirm({ message: i18n.t('uploadDiscardAsk') }).then(function (confirmed) {
      if (!confirmed) {
        return;
      }
      var token = card.getAttribute('data-upload-token');
      button.disabled = true;
      postJson('upload', { action: 'discard', token: token }).then(function (rsp) {
        button.disabled = false;
        if (!rsp || rsp.err !== 'ok') {
          showUploadMessage(errorText(rsp || { err: 'request_failed' }), true);
          return;
        }
        removeUploadDraft(token);
        showUploadMessage(i18n.t('uploadDiscarded'), false);
        reloadBoxIfLoaded();
      }).catch(function (err) {
        button.disabled = false;
        showUploadMessage(errorText({
          err: 'request_failed', msg: String((err && err.message) || err),
        }), true);
      });
    }).catch(function (err) {
      showUploadMessage(errorText({
        err: 'request_failed', msg: String((err && err.message) || err),
      }), true);
    });
  }

  function uploadDraftConfirm(card, button) {
    hostConfirm({
      title: i18n.t('uploadConfirmTitle'),
      message: i18n.t('uploadConfirmAsk'),
      confirmText: i18n.t('uploadConfirmOk'),
      cancelText: i18n.t('uploadCancelBtn'),
    }).then(function (confirmed) {
      if (!confirmed) {
        return;
      }
      var token = card.getAttribute('data-upload-token');
      button.disabled = true;
      postJson('upload', {
        action: 'confirm', token: token, confirm: true,
      }).then(function (rsp) {
        button.disabled = false;
        if (!rsp || rsp.err !== 'ok') {
          showUploadMessage(errorText(rsp || { err: 'request_failed' }), true);
          return;
        }
        removeUploadDraft(token);
        showUploadMessage('', false);
        reloadBoxIfLoaded();
      }).catch(function (err) {
        button.disabled = false;
        showUploadMessage(errorText({
          err: 'request_failed', msg: String((err && err.message) || err),
        }), true);
      });
    }).catch(function (err) {
      showUploadMessage(errorText({
        err: 'request_failed', msg: String((err && err.message) || err),
      }), true);
    });
  }

  function makeUploadField(name, labelKey, type) {
    var wrap = document.createElement('div');
    wrap.className = 'mb-col';
    var label = document.createElement('label');
    label.className = 'field-label';
    label.textContent = i18n.t(labelKey);
    var input = document.createElement('input');
    input.className = 'mb-input';
    input.type = type || 'text';
    input.setAttribute('data-upload-field', name);
    wrap.appendChild(label);
    wrap.appendChild(input);
    return wrap;
  }

  function renderUploadDrafts() {
    if (!dom.uploadDrafts) {
      return;
    }
    dom.uploadDrafts.textContent = '';
    (state.uploadDrafts || []).forEach(function (draft) {
      var card = document.createElement('div');
      card.className = 'upload-draft';
      card.setAttribute('data-upload-token', draft.token);
      var head = document.createElement('div');
      head.className = 'title-row';
      var title = document.createElement('h2');
      title.style.margin = '0';
      title.textContent = draft.title || i18n.t('uploadDraftTitle');
      var badge = document.createElement('span');
      badge.className = 'status-badge';
      badge.textContent = i18n.t('uploadDraftBadge');
      head.appendChild(title);
      head.appendChild(badge);
      card.appendChild(head);

      var grid = document.createElement('div');
      grid.className = 'upload-grid';
      var defs = [
        ['title', 'uploadFieldTitle', 'text'],
        ['author', 'uploadFieldAuthor', 'text'],
        ['publisher', 'uploadFieldPublisher', 'text'],
        ['series', 'uploadFieldSeries', 'text'],
        ['volume', 'uploadFieldVolume', 'text'],
        ['edition', 'uploadFieldEdition', 'text'],
        ['year', 'uploadFieldYear', 'number'],
        ['pages', 'uploadFieldPages', 'number'],
        ['language', 'uploadFieldLanguage', 'text'],
        ['isbn', 'uploadFieldIsbn', 'text'],
        ['categories', 'uploadFieldCategories', 'text'],
      ];
      defs.forEach(function (def) {
        var wrap = makeUploadField(def[0], def[1], def[2]);
        var input = wrap.querySelector('input');
        var value = draft[def[0]];
        if (Array.isArray(value)) {
          value = value.join(', ');
        }
        input.value = value === undefined || value === null ? '' : String(value);
        grid.appendChild(wrap);
      });
      card.appendChild(grid);

      var descWrap = document.createElement('div');
      descWrap.className = 'upload-desc';
      var descLabel = document.createElement('label');
      descLabel.className = 'field-label';
      descLabel.textContent = i18n.t('uploadFieldDescription');
      var desc = document.createElement('textarea');
      desc.className = 'mb-input';
      desc.rows = 3;
      desc.setAttribute('data-upload-field', 'description');
      desc.value = draft.description || '';
      descWrap.appendChild(descLabel);
      descWrap.appendChild(desc);
      card.appendChild(descWrap);

      var adultLabel = document.createElement('label');
      adultLabel.className = 'mb-field';
      adultLabel.style.marginTop = '8px';
      var adult = document.createElement('input');
      adult.type = 'checkbox';
      adult.checked = !!draft.adult;
      adult.setAttribute('data-upload-field', 'adult');
      adultLabel.appendChild(adult);
      adultLabel.appendChild(document.createTextNode(' ' + i18n.t('uploadFieldAdult')));
      card.appendChild(adultLabel);

      var actions = document.createElement('div');
      actions.className = 'upload-actions';
      var saveBtn = document.createElement('button');
      saveBtn.className = 'mb-btn';
      saveBtn.type = 'button';
      saveBtn.textContent = i18n.t('uploadSaveBtn');
      saveBtn.addEventListener('click', function () {
        uploadDraftSave(card, saveBtn);
      });
      var discardBtn = document.createElement('button');
      discardBtn.className = 'mb-btn mb-btn--secondary';
      discardBtn.type = 'button';
      discardBtn.textContent = i18n.t('uploadDiscardBtn');
      discardBtn.addEventListener('click', function () {
        uploadDraftDiscard(card, discardBtn);
      });
      var confirmBtn = document.createElement('button');
      confirmBtn.className = 'mb-btn';
      confirmBtn.type = 'button';
      confirmBtn.textContent = i18n.t('uploadConfirmBtn');
      confirmBtn.addEventListener('click', function () {
        uploadDraftConfirm(card, confirmBtn);
      });
      actions.appendChild(saveBtn);
      actions.appendChild(discardBtn);
      actions.appendChild(confirmBtn);
      card.appendChild(actions);
      dom.uploadDrafts.appendChild(card);
    });
  }

  function loadUploads() {
    return api('upload').then(function (rsp) {
      if (!rsp || rsp.err !== 'ok' || !rsp.data) {
        return;
      }
      state.uploadDrafts = rsp.data.drafts || [];
      renderUploadDrafts();
    }).catch(function () { /* 预览/未登录场景静默 */ });
  }

  // ------------------------------------------------------------------ 我的草稿箱 / 已上传

  function moderationLabel(item) {
    if (item.status === 'accepted') {
      return i18n.t('boxModerationAccepted');
    }
    if (item.status === 'declined') {
      return i18n.t('boxModerationDeclined');
    }
    if (item.status === 'pending') {
      return i18n.t('boxModerationPending');
    }
    return item.status_label || i18n.t('boxModerationPending');
  }

  function moderationClass(status) {
    if (status === 'accepted') {
      return 'status-badge status-ok';
    }
    if (status === 'declined') {
      return 'status-badge status-invalid';
    }
    if (status === 'pending') {
      return 'status-badge status-exhausted';
    }
    return 'status-badge';
  }

  function renderBoxTabs() {
    var draftsCount = (state.boxDrafts || []).length;
    var uploadedCount = (state.boxUploaded || []).length;
    dom.boxTabDrafts.textContent = i18n.t('boxDraftsCount', { count: draftsCount });
    dom.boxTabUploaded.textContent = i18n.t('boxUploadedCount', { count: uploadedCount });
    var draftsActive = state.boxTab !== 'uploaded';
    dom.boxTabDrafts.className = draftsActive
      ? 'mb-btn page-tab is-active' : 'mb-btn mb-btn--secondary page-tab';
    dom.boxTabUploaded.className = !draftsActive
      ? 'mb-btn page-tab is-active' : 'mb-btn mb-btn--secondary page-tab';
    dom.boxTabDrafts.setAttribute('aria-selected', draftsActive ? 'true' : 'false');
    dom.boxTabUploaded.setAttribute('aria-selected', draftsActive ? 'false' : 'true');
  }

  function renderBoxList() {
    dom.boxList.textContent = '';
    var tab = state.boxTab === 'uploaded' ? 'uploaded' : 'drafts';
    var items = tab === 'uploaded'
      ? (state.boxUploaded || []) : (state.boxDrafts || []);
    if (!items.length) {
      var empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = i18n.t(tab === 'uploaded'
        ? 'boxEmptyUploaded' : 'boxEmptyDrafts');
      dom.boxList.appendChild(empty);
      return;
    }
    items.forEach(function (item) {
      var row = document.createElement('div');
      row.className = 'library-item';
      row.setAttribute('data-box-id', item.id || '');
      var main = document.createElement('div');
      main.className = 'library-main';
      if (item.cover) {
        var img = document.createElement('img');
        img.className = 'library-cover';
        img.src = item.cover;
        img.alt = '';
        main.appendChild(img);
      }
      var text = document.createElement('div');
      text.className = 'library-text';
      var title = document.createElement('div');
      title.className = 'library-title';
      var titleText = item.title || i18n.t('untitled');
      if (tab === 'uploaded' && item.url) {
        var link = document.createElement('a');
        link.href = item.url;
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = titleText;
        title.appendChild(link);
      } else {
        title.textContent = titleText;
      }
      text.appendChild(title);
      var parts = [];
      if (item.author) {
        parts.push(item.author);
      }
      if (item.extension) {
        parts.push(String(item.extension).toUpperCase());
      }
      if (item.filesize) {
        parts.push(String(item.filesize));
      }
      var sub = document.createElement('div');
      sub.className = 'library-sub';
      sub.textContent = parts.join(' · ');
      text.appendChild(sub);
      main.appendChild(text);
      row.appendChild(main);
      var badge = document.createElement('span');
      if (tab === 'uploaded') {
        badge.className = moderationClass(item.status);
        badge.textContent = moderationLabel(item);
      } else {
        badge.className = 'status-badge';
        badge.textContent = i18n.t('boxDraftBadge');
      }
      row.appendChild(badge);
      dom.boxList.appendChild(row);
    });
  }

  function renderBox() {
    dom.boxAccount.textContent = state.boxAccount
      ? i18n.t('boxAccount', { account: state.boxAccount }) : '';
    renderBoxTabs();
    renderBoxList();
  }

  function loadBox() {
    if (state.boxLoading) {
      return;
    }
    state.boxLoading = true;
    dom.boxRefreshBtn.disabled = true;
    dom.boxError.hidden = true;
    dom.boxError.textContent = '';
    var reqBody = { action: 'box' };
    if (state.uploadAccountId) {
      reqBody.account_id = state.uploadAccountId;
    }
    postJson('upload', reqBody).then(function (rsp) {
      state.boxLoading = false;
      dom.boxRefreshBtn.disabled = false;
      if (!rsp || rsp.err !== 'ok' || !rsp.data) {
        dom.boxError.textContent = errorText(rsp || { err: 'request_failed' });
        dom.boxError.hidden = false;
        return;
      }
      var data = rsp.data;
      state.boxDrafts = data.drafts || [];
      state.boxUploaded = data.uploaded || [];
      state.boxAccount = (data.account && (data.account.label || data.account.id)) || '';
      state.boxLoaded = true;
      renderBox();
    }).catch(function (err) {
      state.boxLoading = false;
      dom.boxRefreshBtn.disabled = false;
      dom.boxError.textContent = errorText({
        err: 'request_failed', msg: String((err && err.message) || err),
      });
      dom.boxError.hidden = false;
    });
  }

  function switchBoxTab(name) {
    state.boxTab = name === 'uploaded' ? 'uploaded' : 'drafts';
    renderBox();
  }

  function reloadBoxIfLoaded() {
    if (state.boxLoaded) {
      loadBox();
    }
  }

  function clearAccountInputs() {
    dom.accountLabel.value = '';
    dom.remixUserid.value = '';
    dom.remixUserkey.value = '';
    dom.bsrvInput.value = '';
    dom.accountEmail.value = '';
    dom.accountPassword.value = '';
    dom.accountSavePassword.checked = true;
  }

  function addAccount() {
    var mode = dom.accountMode.value;
    var body = {
      action: 'add',
      mode: mode,
      label: dom.accountLabel.value.trim(),
    };
    if (mode === 'password') {
      body.email = dom.accountEmail.value.trim();
      body.password = dom.accountPassword.value;
      body.save_password = dom.accountSavePassword.checked;
      if (!body.email || !body.password) {
        dom.accountNotice.textContent = i18n.t('needCredentials');
        return;
      }
    } else {
      body.remix_userid = dom.remixUserid.value.trim();
      body.remix_userkey = dom.remixUserkey.value.trim();
      body.bsrv = dom.bsrvInput.value.trim();
      if (!body.remix_userid && !body.remix_userkey && !body.bsrv) {
        dom.accountNotice.textContent = i18n.t('needCookies');
        return;
      }
    }
    dom.addAccountBtn.disabled = true;
    dom.accountNotice.textContent = i18n.t('accountAdding');
    postJson('accounts', body).then(function (rsp) {
      dom.addAccountBtn.disabled = false;
      if (!rsp || rsp.err !== 'ok') {
        dom.accountNotice.textContent = errorText(rsp || { err: 'request_failed' });
        return;
      }
      clearAccountInputs();
      state.accounts = (rsp.data && rsp.data.accounts) || state.accounts;
      state.accountsLoaded = true;
      renderAccounts();
      setAccountQuotaStatus('', false);
      dom.accountNotice.textContent = i18n.t('accountAdded');
    }).catch(function (err) {
      dom.addAccountBtn.disabled = false;
      dom.accountNotice.textContent = errorText({
        err: 'request_failed', msg: String((err && err.message) || err),
      });
    });
  }

  // ------------------------------------------------------------------ 错误

  function errorText(rsp) {
    var code = (rsp && rsp.err) || 'unknown';
    var key = 'error.' + code;
    var text = i18n.t(key);
    var msg = (rsp && rsp.msg) || '';
    if (text === key) {
      return msg || code;
    }
    return msg ? text + ' — ' + msg : text;
  }

  function renderError(rsp) {
    state.lastError = rsp;
    dom.error.textContent = rsp ? errorText(rsp) : '';
    dom.error.hidden = !rsp;
  }

  // ------------------------------------------------------------------ 事件

  dom.healthBtn.addEventListener('click', doHealth);
  dom.settingsBtn.addEventListener('click', function () {
    dom.settingsPanel.hidden = !dom.settingsPanel.hidden;
  });
  dom.saveBtn.addEventListener('click', saveSettings);
  dom.searchBtn.addEventListener('click', function () { doSearch(1); });
  dom.qInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') {
      doSearch(1);
    }
  });
  dom.advBtn.addEventListener('click', function () {
    dom.advPanel.hidden = !dom.advPanel.hidden;
  });
  dom.prevBtn.addEventListener('click', function () {
    if (state.page > 1) {
      doSearch(state.page - 1);
    }
  });
  dom.nextBtn.addEventListener('click', function () {
    doSearch(state.page + 1);
  });
  dom.doneClose.addEventListener('click', hideDone);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hideDone();
    }
  });
  window.addEventListener('pageshow', hideDone);
  dom.accountsToggle.addEventListener('click', function () {
    dom.accountsPanel.hidden = !dom.accountsPanel.hidden;
  });
  dom.accountsRefresh.addEventListener('click', function () {
    refreshAccountQuotas();
  });
  function syncAccountMode() {
    var password = dom.accountMode.value === 'password';
    dom.passwordFields.hidden = !password;
    dom.cookieFields.hidden = password;
  }

  dom.accountMode.addEventListener('change', syncAccountMode);
  syncAccountMode();
  dom.addAccountBtn.addEventListener('click', addAccount);
  dom.tabDownload.addEventListener('click', function () { switchTab('download'); });
  dom.tabUpload.addEventListener('click', function () { switchTab('upload'); });
  dom.boxRefreshBtn.addEventListener('click', loadBox);
  dom.boxTabDrafts.addEventListener('click', function () { switchBoxTab('drafts'); });
  dom.boxTabUploaded.addEventListener('click', function () { switchBoxTab('uploaded'); });
  dom.uploadAccountSelect.addEventListener('change', function () {
    state.uploadAccountId = dom.uploadAccountSelect.value;
    if (state.boxLoaded && state.activeTab === 'upload') {
      loadBox();
    }
  });
  dom.librarySearchBtn.addEventListener('click', searchLibrary);
  dom.libraryQ.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') {
      searchLibrary();
    }
  });
  dom.libraryPrevBtn.addEventListener('click', function () {
    if (!state.librarySearching && state.libraryPage > 1) {
      fetchLibraryPage(state.libraryQuery, state.libraryPage - 1);
    }
  });
  dom.libraryNextBtn.addEventListener('click', function () {
    if (!state.librarySearching && state.libraryPage < state.libraryTotalPages) {
      fetchLibraryPage(state.libraryQuery, state.libraryPage + 1);
    }
  });
  dom.accountEditSave.addEventListener('click', saveAccountCredentials);
  dom.accountEditCancel.addEventListener('click', closeCredentialsEditor);
  [dom.accountEditEmail, dom.accountEditPassword]
    .forEach(function (input) {
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          saveAccountCredentials();
        }
      });
    });

  dom.resultList.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-action="download"]');
    if (!button) {
      return;
    }
    var item = button.closest('.result-item');
    if (item) {
      onDownload(item.getAttribute('data-book-token'), item, button);
    }
  });

  dom.accountList.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-account-action]');
    if (!button) {
      return;
    }
    onAccountAction(button.getAttribute('data-account-action'),
      button.getAttribute('data-account-id'));
  });

  i18n.onChange(function () {
    renderSearchButton();
    buildFilters(state.meta);
    renderAccounts();
    renderLibrarySearchButton();
    renderLibraryResults();
    renderUploadDrafts();
    if (state.boxLoaded) {
      renderBox();
    }
    updateDoneText();
    if (state.results.length) {
      renderResults({ page: state.page });
    }
    Object.keys(state.jobs).forEach(function (jobId) {
      renderJob(state.jobs[jobId]);
    });
    if (state.lastError) {
      renderError(state.lastError);
    }
  });

  i18n.ready.then(function () {
    renderSearchButton();
    renderLibrarySearchButton();
    renderLibraryResults();
    renderUploadDrafts();
    if (state.boxLoaded) {
      renderBox();
    }
    updateDoneText();
  });
  switchTab('download');
  loadConfig();
  loadAccounts(true);
  loadUploads();
  api('progress').then(function (rsp) {
    // 只恢复进行中的任务；completed/failed/cancelled 是上一次会话的残留，
    // 重新进入工具时不再回放 doneMsg / 旧错误。
    handleProgress(rsp, true);
  }).catch(function () { /* 宿主未登录等场景静默 */ });
})();
