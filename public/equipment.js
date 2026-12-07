const lookup = document.querySelector('#equipment-lookup');

function storeIdentifier(slug, serial, complete = true) {
  try {
    sessionStorage.setItem('lc-equipment-selection', JSON.stringify({ slug, serial, complete }));
  } catch {
    // The user can enter the identifier on the model page when storage is unavailable.
  }
}

function fillIdentifier() {
  const registration = document.querySelector('#register-equipment[data-model]');
  const field = registration?.querySelector('[name=serial]');
  if (!field) return;
  try {
    const selected = JSON.parse(sessionStorage.getItem('lc-equipment-selection') || 'null');
    if (selected?.slug !== registration.dataset.model || typeof selected.serial !== 'string') return;
    if (selected.complete) field.value = selected.serial;
    else field.placeholder = selected.serial + "…";
    sessionStorage.removeItem('lc-equipment-selection');
  } catch {
    // The model page can be used without browser storage.
  }
}

if (lookup) {
  const brand = lookup.querySelector('#lookup-brand');
  const series = lookup.querySelector('#lookup-series');
  const model = lookup.querySelector('#lookup-model');
  const submit = lookup.querySelector('#lookup-submit');
  const status = lookup.querySelector('#lookup-status');
  const serial = lookup.querySelector('#lookup-serial');
  const serialStatus = lookup.querySelector('#serial-status');
  const matches = lookup.querySelector('#serial-matches');
  const manual = lookup.querySelector('.manual-equipment-link');
  const reference = lookup.querySelector('#lookup-series-reference');
  let filterRequest;
  let serialRequest;
  let timer;

  function options(select, placeholder, rows = []) {
    select.replaceChildren(new Option(placeholder, ''));
    for (const [value, text, sourceUrl] of rows) {
      const option = new Option(text, value);
      if (sourceUrl) option.dataset.source = sourceUrl;
      select.add(option);
    }
    select.disabled = rows.length === 0;
  }

  function queueSerialSearch() {
    clearTimeout(timer);
    serialRequest?.abort();
    matches.replaceChildren();
    const value = serial.value.trim();
    const enoughDigits = (value.match(/\d/g)?.length ?? 0) >= 5;
    serialStatus.textContent = value && !enoughDigits ? 'Enter at least 5 digits.' : '';
    if (!enoughDigits) return;
    const controller = new AbortController();
    serialRequest = controller;
    timer = setTimeout(async () => {
      try {
        const response = await fetch('/api/catalog/serial-suggestions', {
          method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ serial: value, brand: brand.value, series: series.value }),
        });
        if (!response.ok) throw new Error('Lookup failed');
        const rows = await response.json();
        if (controller.signal.aborted) return;
        serialStatus.textContent = rows.length
          ? 'Select a possible match and confirm the model and serial on the nameplate.'
          : 'No serial ranges match. Choose a model or enter its nameplate details.';
        for (const row of rows) {
          const item = document.createElement('li');
          const link = document.createElement('a');
          link.href = '/equipment/' + encodeURIComponent(row.slug);
          link.textContent = row.brand + ' ' + row.series + ' - ' + row.model_number + ' ' + row.serial;
          link.addEventListener('click', () => storeIdentifier(row.slug, row.serial, row.complete));
          const note = document.createElement('small');
          note.textContent = [row.is_demo && 'Demo range', !row.complete && 'Partial serial'].filter(Boolean).join(' · ');
          item.append(link);
          if (note.textContent) item.append(note);
          matches.append(item);
        }
      } catch {
        if (!controller.signal.aborted) serialStatus.textContent = 'Serial lookup is temporarily unavailable.';
      }
    }, 300);
  }

  async function loadOptions(select, placeholder, path, emptyMessage, map) {
    filterRequest?.abort();
    const controller = new AbortController();
    filterRequest = controller;
    options(select, placeholder);
    status.textContent = path ? 'Loading…' : '';
    if (!path) return;
    try {
      const response = await fetch(path, { signal: controller.signal });
      if (!response.ok) throw new Error('Lookup failed');
      const rows = await response.json();
      if (controller.signal.aborted) return;
      options(select, placeholder, rows.map(map));
      status.textContent = rows.length ? '' : emptyMessage;
    } catch {
      if (!controller.signal.aborted) status.textContent = 'Options could not load. Use Browse models to refresh.';
    }
  }

  function updateSeriesLinks() {
    const params = new URLSearchParams();
    if (brand.value) params.set('brand', brand.value);
    if (series.value) params.set('series', series.value);
    if (manual) manual.href = '/workspace/assets/new' + (params.size ? '?' + params : '');
    const url = URL.parse(series.selectedOptions[0]?.dataset.source || '');
    reference.replaceChildren();
    reference.hidden = url?.protocol !== 'https:';
    if (!reference.hidden) {
      const link = document.createElement('a');
      link.href = url.href;
      link.rel = 'noopener noreferrer';
      link.textContent = 'Series reference ↗';
      reference.append(link);
    }
  }

  brand.addEventListener('change', () => {
    options(model, 'Choose a model');
    submit.textContent = 'Browse models';
    lookup.querySelector('.brand-reference')?.remove();
    queueSerialSearch();
    loadOptions(series, 'Choose a series', brand.value && '/api/catalog/series?brand=' + encodeURIComponent(brand.value),
      'No series documented for this brand yet.', row => [row.id, row.name, row.source_url]);
    updateSeriesLinks();
  });
  series.addEventListener('change', () => {
    submit.textContent = 'Browse models';
    updateSeriesLinks();
    queueSerialSearch();
    const params = new URLSearchParams({ brand: brand.value, series: series.value });
    loadOptions(model, 'Choose a model', series.value && '/api/catalog/models?' + params, 'Series documented. Individual models are pending.',
      row => [row.slug, row.model_number]);
  });
  model.addEventListener('change', () => { submit.textContent = model.value ? 'View model' : 'Browse models'; });
  serial.addEventListener('input', queueSerialSearch);
  lookup.querySelector('form').addEventListener('submit', () => {
    if (model.value && serial.value.trim()) storeIdentifier(model.value, serial.value.trim());
  });
}

fillIdentifier();
