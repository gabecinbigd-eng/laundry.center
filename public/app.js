const ask = document.querySelector('#ask-form');

ask?.addEventListener('submit', async event => {
  event.preventDefault();
  const output = document.querySelector('#answer');
  const button = ask.querySelector('button');
  output.textContent = 'Checking the catalog…';
  button.disabled = true;
  try {
    const response = await fetch(ask.action, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(new FormData(ask))) });
    const payload = await response.json();
    output.replaceChildren();
    const summary = document.createElement('p');
    summary.className = 'answer-text';
    summary.textContent = payload.answer || payload.error;
    output.append(summary);
    if (payload.sources?.length) {
      const heading = document.createElement('h2');
      heading.textContent = 'Sources';
      const list = document.createElement('ol');
      for (const source of payload.sources) {
        const item = document.createElement('li');
        const url = URL.parse(source.url);
        if (url?.protocol === 'https:') {
          const link = document.createElement('a');
          link.textContent = source.title;
          link.href = url.href;
          item.append(link);
        } else item.textContent = source.title;
        item.append(' · Checked ' + source.verified);
        list.append(item);
      }
      output.append(heading, list);
    }
  } catch {
    output.textContent = 'The catalog assistant is unavailable. Try again later.';
  } finally {
    button.disabled = false;
  }
});
