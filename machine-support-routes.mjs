import { scopedSql, workspaceWide } from './location-access.mjs';
import QRCode from 'qrcode';
import { random, withinLimit } from './auth.mjs';
import { validCode } from './account-security.mjs';
import { query } from './db.mjs';
import { canOperate } from './permissions.mjs';
import { customerReport, machineLabel, parseCustomerReport, setMachineDowntime } from './machine-support.mjs';
import { deliverMachineNotification } from './machine-notifications.mjs';
import { escape as e } from './views.mjs';

const publicPath = '/machine-support/:code';
const privatePath = '/workspace/assets/:asset/support';
const id = raw=>typeof raw==='string' && /^[1-9]\d{0,9}$/.test(raw) && Number(raw)<=2147483647 ? Number(raw) : null;
const limited = (res,seconds)=>res.set('Retry-After',String(seconds)).status(429)
  .page('Too many requests','<section class="section narrow"><h1>Too many requests</h1><p>Please try again later.</p></section>');

function reportForm(asset,code,values={},error='') {
  return `<section class="section narrow"><h1>Machine support</h1><p>${e(asset.name)}</p>
    <form class="panel stack" method="post" action="/machine-support/${code}">
    ${error?`<p role="alert">${e(error)}</p>`:''}
    <input type="hidden" name="submission" value="${validCode(values.submission)?values.submission:random()}">
    <label>How can we help?<select name="kind" required>
      <option value="problem">Report a problem</option>
      <option value="refund" ${values.kind==='refund'?'selected':''}>Request a refund</option>
    </select></label>
    <label>Email (required for a refund)<input type="email" name="email" maxlength="254" autocomplete="email" value="${e(values.email)}"></label>
    <label>What happened?<textarea name="details" maxlength="1000" rows="5" required>${e(values.details)}</textarea></label>
    <p>For a refund, include the amount, time and payment method. Please leave out card and bank numbers.</p>
    <button>Send to the store</button></form></section>`;
}

function labelPage(user,asset,intervals) {
  const base = '/workspace/assets/'+asset.id+'/support';
  const active = intervals[0] && !intervals[0].ended_at;
  return `<section class="section narrow machine-support-page">
    <p class="machine-no-print"><a href="/workspace#fleet">Equipment fleet</a></p>
    <h1>${e(asset.name)}</h1>
    <article class="panel machine-label"><h2>Machine support</h2><p>Scan to report a problem or request a refund</p>
      <img width="280" height="280" src="${base}/qr.png" alt="Machine support QR code">
      <p class="machine-no-print"><a href="${base}/qr.png?download=1">Download QR code</a> ·
      <a href="/machine-support/${asset.support_code}">Open customer page</a></p></article>
    <section class="section machine-no-print"><h2>Downtime</h2>
    <p>${active?'Out of service':'No open downtime'}. Customer reports appear in <a href="/workspace#service-history">Service history</a>.</p>
    <form class="panel stack" action="${base}/downtime" method="post">
      <input type="hidden" name="csrf" value="${e(user.csrf)}">
      <input type="hidden" name="action" value="${active?'end':'start'}">
      ${active?'':'<label>Reason<input name="reason" maxlength="200" required></label>'}
      <button>${active?'Return to service':'Mark out of service'}</button></form>
    <h3>Recent downtime intervals</h3>
    ${intervals.length?`<div class="part-grid"><table><thead><tr><th scope="col">Started (UTC)</th>
      <th scope="col">Ended (UTC)</th><th scope="col">Reason</th></tr></thead>
      <tbody>${intervals.map(row=>`<tr><td>${e(row.started_at)}</td><td>${e(row.ended_at || 'Ongoing')}</td><td>${e(row.reason)}</td></tr>`).join('')}</tbody>
      </table></div>`:'<p>No downtime recorded.</p>'}
    </section></section>`;
}

export function registerMachineSupport(app,{origin,privatePage,protectedWrite,limit=withinLimit,notify=deliverMachineNotification}) {
  app.use('/machine-support',(req,res,next)=>{
    res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'});
    next();
  });
  const lookup = async(req,res,next)=>{
    if (!validCode(req.params.code)) return res.sendStatus(404);
    const [asset] = await query('SELECT name FROM assets WHERE support_code=?',[req.params.code]);
    if (!asset) return res.sendStatus(404);
    req.supportAsset = asset;
    next();
  };
  app.get(publicPath,async(req,res,next)=>{
    if (!await limit('machine-support:read:'+req.ip,90,300)) return limited(res,300);
    next();
  },lookup,(req,res)=>{
    const received = req.query.received==='1';
    return res.page(received?'Report received':'Machine support',received?
      '<section class="section narrow"><h1>Report received</h1><p>The store can review your report. Refund requests are subject to store review.</p></section>':
      reportForm(req.supportAsset,req.params.code));
  });
  app.post(publicPath,async(req,res,next)=>{
    if (req.headers.origin!==origin) return res.sendStatus(403);
    if (!await limit('machine-support:submit:'+req.ip,8,900)) return limited(res,900);
    next();
  },lookup,async(req,res)=>{
    const report = parseCustomerReport(req.body);
    if (!report) return res.status(422).page('Machine support',reportForm(req.supportAsset,req.params.code,req.body,
      'Enter details and provide a valid email for a refund.'));
    if (!await limit('machine-support:machine:'+req.params.code,24,3600)) return limited(res,3600);
    const created = await customerReport(req.params.code,report);
    if (!created) return res.sendStatus(404);
    if (created.created) {
      try { await notify(created.orderId,origin); } catch { /* The persisted notification can be retried. */ }
    }
    return res.redirect(303,'/machine-support/'+req.params.code+'?received=1');
  });

  const operator = async(req,res,next)=>{
    if (!canOperate(req.user)) return res.sendStatus(403);
    if (!workspaceWide(req.user)) {
      const scope=scopedSql(req.user,'a.location_id');
      const [asset]=await query('SELECT a.id FROM assets a WHERE a.id=? AND a.org_id=?'+scope.sql,
        [id(req.params.asset),req.user.org_id,...scope.values]);
      if (!asset) return res.sendStatus(404);
    }
    next();
  };
  app.get(privatePath,privatePage,operator,async(req,res)=>{
    const assetId = id(req.params.asset);
    const asset = assetId && await machineLabel(req.user.org_id,assetId);
    if (!asset) return res.sendStatus(404);
    const intervals = await query(`SELECT started_at,ended_at,reason FROM machine_downtime
      WHERE asset_id=? ORDER BY started_at DESC,id DESC LIMIT 30`,[asset.id]);
    res.page('Machine QR and downtime',labelPage(req.user,asset,intervals));
  });
  app.get(privatePath+'/qr.png',privatePage,operator,async(req,res)=>{
    const assetId = id(req.params.asset);
    const asset = assetId && await machineLabel(req.user.org_id,assetId);
    if (!asset) return res.sendStatus(404);
    const png = await QRCode.toBuffer(origin+'/machine-support/'+asset.support_code,
      {type:'png',scale:8,margin:4,errorCorrectionLevel:'Q'});
    if (req.query.download==='1') res.attachment('machine-'+asset.id+'-support.png');
    res.type('png').send(png);
  });
  app.post(privatePath+'/downtime',protectedWrite,operator,async(req,res)=>{
    if (req.headers.origin!==origin) return res.sendStatus(403);
    const assetId = id(req.params.asset);
    if (!assetId) return res.sendStatus(404);
    const result = await setMachineDowntime(req.user,assetId,req.body.action,req.body.reason);
    if (result==='missing') return res.sendStatus(404);
    if (result==='invalid') return res.sendStatus(422);
    const path = '/workspace/assets/'+assetId+'/support';
    if (result==='conflict') return res.status(409).page('Downtime changed',
      '<section class="section narrow"><h1>Downtime changed</h1><a href="'+path+'">Review machine status</a></section>');
    res.redirect(303,path);
  });
}
