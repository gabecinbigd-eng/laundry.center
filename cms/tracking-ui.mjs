import { escapeHtml as e } from './tracking.mjs';

const names={o:'Image loaded',c:'Click',s:'Share-page visit'};
export function trackingReport(db,res,url,project,id,reply,notFound) {
  const campaign=db.prepare('SELECT name FROM campaigns WHERE project=? AND id=?').get(project,id);
  if (!campaign) return notFound(res);
  const totals=db.prepare(`SELECT kind,client,count(*) AS total,count(DISTINCT mail) AS deliveries FROM tracking_events
    WHERE project=? AND campaign=? GROUP BY kind,client`).all(project,id);
  const overall=db.prepare(`SELECT kind,count(*) AS total,count(DISTINCT mail) AS deliveries FROM tracking_events
    WHERE project=? AND campaign=? GROUP BY kind`).all(project,id);
  const path='/p/'+project+'/tracking/'+id;
  const selected=url.searchParams.get('delivery');
  const table=rows=>'<table><thead><tr><th>Event</th><th>Client signal</th><th>Total</th><th>Unique deliveries</th></tr></thead><tbody>'+
    rows.map(row=>'<tr><td>'+names[row.kind]+'</td><td>'+e(row.client || 'All requests')+'</td><td>'+row.total+'</td><td>'+row.deliveries+'</td></tr>').join('')+'</tbody></table>';
  let body='<p><a href="/p/'+project+'/campaigns">Back to campaigns</a></p>'+
    '<p>Unique counts deliveries with at least one matching event in the retention window. Image loads may be blocked, cached or fetched by a privacy service. Repeated requests can reuse the same delivery token, including in ordinary forwards.</p>'+
    '<h2>Campaign totals</h2>'+table(overall)+'<h2>Request classifications</h2>'+table(totals);
  if (selected!==null) {
    if (!/^\d+$/.test(selected)) return notFound(res);
    const mail=db.prepare('SELECT recipient,mode FROM marketing_mail WHERE project=? AND campaign=? AND id=?').get(project,id,selected);
    if (!mail) return notFound(res);
    const events=db.prepare(`SELECT kind,at,client,location FROM tracking_events
      WHERE project=? AND campaign=? AND mail=? ORDER BY at DESC,id DESC LIMIT 501`).all(project,id,selected);
    body+='<h2>Delivery timeline</h2><p>'+e(mail.recipient)+' · '+e(mail.mode)+'</p><p>Request location describes the network request and may belong to a proxy.</p>'+
      (events.length>500?'<p>Showing the latest 500 events.</p>':'')+'<ol>'+
      events.slice(0,500).map(row=>'<li>'+e(row.at)+' · '+names[row.kind]+' · '+e(row.client)+' · '+e(row.location||'Request location unavailable')+'</li>').join('')+'</ol>';
  } else {
    const before=url.searchParams.get('before')||'9223372036854775807';
    if (!/^\d{1,19}$/.test(before)) return notFound(res);
    const deliveries=db.prepare(`SELECT id,recipient,mode FROM marketing_mail WHERE project=? AND campaign=? AND id<?
      ORDER BY id DESC LIMIT 101`).all(project,id,before);
    body+='<h2>Deliveries</h2><ul>'+deliveries.slice(0,100).map(row=>'<li><a href="'+path+'?delivery='+row.id+'">'+e(row.recipient)+'</a> · '+e(row.mode)+'</li>').join('')+'</ul>'+
      (deliveries.length>100?'<p><a href="'+path+'?before='+deliveries[99].id+'">Older deliveries</a></p>':'');
  }
  return reply(res,200,campaign.name+' activity',body);
}
