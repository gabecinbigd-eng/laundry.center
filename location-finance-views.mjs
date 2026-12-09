import { canConfigureFinance } from './permissions.mjs';
import { expenseCategories, expenseLabel } from './location-finance.mjs';
import { mappingColumns } from './payment-connectors.mjs';
import { escape as e } from './views.mjs';
import { todayDate } from './fleet.mjs';

const root = location => '/workspace/locations/'+location.id+'/financials';
const hidden = (key,value)=>`<input type="hidden" name="${key}" value="${e(value)}">`;
const csrf = user=>hidden('csrf',user.csrf);
const dateFields = period=>hidden('start',period.start)+hidden('end',period.end);
const option = (value,label)=>`<option value="${e(value)}">${e(label)}</option>`;

export function financeError(loc,message) {
  return `<section class="section narrow"><h1>Check location financials</h1>
    <p role="alert">${e(message)}</p><a href="${root(loc)}">Return to location financials</a></section>`;
}

function pnl(revenue,expenseTotals,hasRevenue,money) {
  const expenseTotal = expenseTotals.reduce((sum,row)=>sum+Number(row.total),0);
  return `<section class="panel" id="profit-and-loss"><h2>Profit and loss</h2>
    ${hasRevenue?'':'<p>No revenue was imported for this range. The result reflects recorded expenses only.</p>'}
    <dl class="finance-pnl">
      <div><dt>Imported gross revenue</dt><dd>${money(revenue.gross)}</dd></div>
      <div><dt>Refunds and negative adjustments</dt><dd>${money(-revenue.refunds)}</dd></div>
      <div><dt>Net revenue</dt><dd><strong>${money(revenue.net)}</strong></dd></div>
      ${expenseTotals.map(row=>`<div><dt>${e(expenseLabel(row.category))}</dt><dd>${money(row.total)}</dd></div>`).join('')}
      <div><dt>Total operating expenses</dt><dd>${money(expenseTotal)}</dd></div>
      <div><dt>Operating profit or loss</dt><dd><strong>${money(revenue.net-expenseTotal)}</strong></dd></div>
    </dl>
    <p>Based on imported sales, refunds, and operating expenses entered for this period.</p></section>`;
}

function expenseSection(user,loc,period,expenses,money) {
  const path = root(loc)+'/expenses';
  const date = todayDate();
  return `<section class="section" id="expenses"><h2>Expenses</h2>
    <details><summary>Record an expense</summary>
      <form class="panel stack" method="post" action="${path}">
      ${csrf(user)}${dateFields(period)}${hidden('currency',loc.finance_currency)}
      <div class="grid two">
        <label>Expense date<input type="date" name="date" value="${date>=period.start && date<=period.end?date:period.end}" required></label>
        <label>Category<select name="category" required><option value="">Select a category</option>
          ${expenseCategories.map(([key,label])=>option(key,label)).join('')}</select></label>
      </div>
      <label>Description<input name="description" maxlength="200" required></label>
      <label>Amount (${e(loc.finance_currency)})<input name="amount" type="number" min="0.01" max="999999999.99" step="0.01" required></label>
      <button>Save expense</button></form></details>
    ${expenses.length?`<div class="part-grid"><table><thead><tr><th scope="col">Date</th><th scope="col">Category</th>
      <th scope="col">Description</th><th scope="col">Amount</th><th scope="col">Action</th></tr></thead>
      <tbody>${expenses.map(row=>`<tr><td>${e(row.expense_date)}</td><td>${e(expenseLabel(row.category))}</td>
        <th scope="row">${e(row.description)}</th><td>${money(row.amount_minor)}</td>
        <td><form method="post" action="${path}/${row.id}/void">${csrf(user)}${dateFields(period)}<button>Void</button></form></td></tr>`).join('')}
      </tbody></table></div>`:'<p>No expenses recorded in this range.</p>'}
    ${expenses.length===100?'<p>Showing the latest 100 expenses in this range. Narrow the dates to find earlier entries.</p>':''}</section>`;
}

function machineSection(machines,money) {
  return `<section class="section" id="machine-revenue"><h2>Machine revenue</h2>
    <p>A machine is flagged when its net revenue is below 70% of the median for at least two comparable machines in a period of 14 days or more. A peer must have recorded turns and revenue. Comparisons use the same model or documented similar capacity in the same catalog category.</p>
    ${machines.length?`<div class="part-grid"><table><thead><tr><th scope="col">Machine</th><th scope="col">Net revenue</th>
      <th scope="col">Turns</th><th scope="col">Net revenue per turn</th><th scope="col">Peer median</th><th scope="col">Review</th></tr></thead>
      <tbody>${machines.map(machine=>`<tr><th scope="row">${e(machine.name)}${machine.current_location===0?'<small>Moved from location</small>':''}</th>
        <td>${money(machine.net)}</td><td>${machine.turns ?? '—'}</td><td>${money(machine.perTurn)}</td>
        <td>${money(machine.benchmark)}</td><td>${machine.underperforming?`<strong>Underperforming</strong>
          ${machine.candidates?.length?`<small>Catalog candidates</small><ul>${machine.candidates.map(model=>
            `<li><a href="/equipment/${encodeURIComponent(model.slug)}">${e(model.brand+' '+model.model_number)}</a>
              <small>${model.difference===null?'Verify capacity':'Comparable documented capacity'}</small></li>`).join('')}</ul>`:'<small>No comparable catalog candidates found.</small>'}`:'—'}</td></tr>`).join('')}
      </tbody></table></div><p>Review pricing, downtime, demand, and installation requirements before replacing a machine.</p>`:'<p>No registered machine revenue for this location yet.</p>'}
    </section>`;
}

function importSection(user,loc,data) {
  const {connectors,imports,mappings,receipt,machines} = data;
  const path = root(loc);
  const active = machines.filter(machine=>machine.current_location!==0);
  return `<section class="section" id="imports"><h2>Payment exports</h2>
    ${receipt?`<p role="status">Import complete. ${receipt.inserted_rows} added · ${receipt.duplicate_rows} duplicates skipped.</p>`:''}
    <details ${receipt?'open':''}><summary>Import a payment export</summary>
      <form class="panel stack" method="post" action="${path}/import" enctype="multipart/form-data">
      ${csrf(user)}
      <div class="grid two"><label>Connector<select name="connector" required>${connectors.map(connector=>option(connector.id,connector.label)).join('')}</select></label>
        <label>Source key<input name="source" maxlength="48" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]{0,47}" placeholder="store-card-system" required></label></div>
      <p>Use the same source key for every export from the same system. Include settled sales and refunds. Omit wallet top-ups and other duplicate records of the same sale.</p>
      <label>CSV export<input type="file" name="file" accept="${e(connectors.map(connector=>connector.accept).join(','))}" required></label>
      <div class="grid two"><label>Delimiter<select name="delimiter">${option('comma','Comma')}${option('semicolon','Semicolon')}${option('tab','Tab')}</select></label>
      <label>Amount format<select name="unit">${option('major','Decimal amount (12.50)')}${option('minor','Minor units (1250)')}</select></label></div>
      <fieldset><legend>CSV column names</legend><div class="grid two">
      ${mappingColumns.map(([key,label,value,required])=>`<label>${label}<input name="${key}" maxlength="150" value="${e(value)}" ${required?'required':''}></label>`).join('')}
      </div></fieldset>
      <p>Use local dates in YYYY-MM-DD format. Enter refunds as negative amounts. Clear optional mappings for columns your file lacks.
        With no turns column, each positive machine payment counts as one turn. Leave machine blank for store-level revenue.</p>
      <p>Files are limited to 2 MB and 5,000 data rows. Currency must match ${e(loc.finance_currency)}.</p>
      <button>Import transactions</button></form></details>
    <details><summary>Map an export machine ID</summary>
      ${active.length?`<form class="panel stack" action="${path}/machine-mapping" method="post">${csrf(user)}
      <p>A unique equipment serial number at this location matches automatically. Map other identifiers before importing.</p>
      <label>Source key<input name="source" maxlength="48" required></label>
      <label>Export machine ID<input name="machine" maxlength="120" required></label>
      <label>Registered machine<select name="asset" required><option value="">Choose a machine</option>
        ${active.map(machine=>option(machine.id,machine.name+' · '+machine.serial_number)).join('')}</select></label>
      <button>Save machine mapping</button></form>`:'<p>Register a machine at this location to create a mapping.</p>'}
      ${mappings.length?`<ul>${mappings.map(row=>`<li>${e(row.source_key)} · ${e(row.machine_key)} → ${e(row.name)}
        ${row.current_location?'':' (moved from location)'}</li>`).join('')}</ul>`:''}</details>
    ${imports.length?`<h3>Recent imports</h3><ul>${imports.map(row=>`<li>${e(row.imported_at)} UTC · ${e(row.source_key)} · ${row.inserted_rows} added · ${row.duplicate_rows} skipped</li>`).join('')}</ul>`:''}
    </section>`;
}

export function financeView(user,loc,data) {
  const {period,revenue,week,hasRevenue,expenseTotals,expenses,machines} = data;
  const format = new Intl.NumberFormat('en-US',{style:'currency',currency:loc.finance_currency});
  const money = amount=>amount==null?'—':format.format(Number(amount)/100);
  const area = Number(loc.floor_area_sqft);
  const peak = Math.max(1,...week.map(row=>Math.abs(row.net)));
  return `<section class="section location-finance"><p><a href="/workspace#locations">Locations</a> ·
    <a href="#imports">Payment exports</a> · <a href="#expenses">Expenses</a></p>
    <h1>Location financials</h1><p class="intro">${e(loc.name)} · ${e(loc.finance_currency)}</p>
    <form class="panel finance-period" method="get" action="${root(loc)}">
      <label>Start date<input type="date" name="start" value="${e(period.start)}" required></label>
      <label>End date<input type="date" name="end" value="${e(period.end)}" required></label><button>Apply date range</button></form>
    <div class="grid two">
      ${pnl(revenue,expenseTotals,hasRevenue,money)}
      <section class="panel"><h2>Revenue efficiency</h2>
        <dl class="finance-pnl">
          <div><dt>Net machine revenue per turn</dt><dd>${money(revenue.turns?revenue.machineNet/revenue.turns:null)}</dd></div>
          <div><dt>Recorded machine turns</dt><dd>${revenue.turns}</dd></div>
          <div><dt>Net revenue per square foot</dt><dd>${money(area && hasRevenue?revenue.net/area:null)}</dd></div>
          <div><dt>Floor area</dt><dd>${area?e(area.toLocaleString('en-US'))+' sq ft':'Not entered'}</dd></div>
          <div><dt>Revenue without machine attribution</dt><dd>${money(revenue.net-revenue.machineNet)}</dd></div>
        </dl>
        ${canConfigureFinance(user)?`<details><summary>Set currency and floor area</summary>
          <form class="panel stack" method="post" action="${root(loc)}/settings">${csrf(user)}
          <label>Currency code<input name="currency" maxlength="3" value="${e(loc.finance_currency)}" required></label>
          <label>Floor area (sq ft)<input name="floor_area" type="number" min="0.01" max="99999999.99" step="0.01" value="${e(loc.floor_area_sqft)}"></label>
          <button>Save settings</button></form></details>`:''}</section>
    </div>
    <section class="section"><h2>Revenue by day of week</h2>
      <div class="part-grid"><table><thead><tr><th scope="col">Day</th><th scope="col">Net revenue</th>
        <th scope="col">Days with imports</th><th scope="col">Average per reported day</th></tr></thead><tbody>
        ${week.map(row=>`<tr><th scope="row">${row.label}</th><td class="weekday-revenue">${money(row.net)}
          ${row.days?`<meter min="0" max="${peak}" value="${Math.abs(row.net)}" aria-label="Magnitude of net revenue"></meter>`:''}</td>
          <td>${row.days}</td><td>${money(row.days?row.net/row.days:null)}</td></tr>`).join('')}
      </tbody></table></div></section>
    ${machineSection(machines,money)}
    ${expenseSection(user,loc,period,expenses,money)}
    ${importSection(user,loc,data)}
    </section>`;
}
