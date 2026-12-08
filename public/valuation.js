document.addEventListener('click', event => {
  const button=event.target.closest('button');
  if (!button) return;
  if ('removeRow' in button.dataset) {
    button.closest('[data-valuation-row]')?.remove();
    return;
  }
  const type=button.dataset.addRow;
  if (!['equipment','expansion'].includes(type)) return;
  const area=document.getElementById(type+'-inputs');
  const limit=type==='equipment'?100:15;
  if (area.children.length>=limit) return;
  const row=document.getElementById(type+'-template').content.cloneNode(true);
  area.append(row);
  area.lastElementChild.querySelector('input').focus();
});
