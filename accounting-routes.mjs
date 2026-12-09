import { escape as e } from './views.mjs';
import { canAccessFinance, canConfigureFinance } from './permissions.mjs';
import { workspaceWide } from './location-access.mjs';
import { qboClient, qboSandboxConfig, accountingError } from './accounting-qbo.mjs';
import { validateMaps } from './accounting-model.mjs';
import { accountingCsv } from './accounting-csv.mjs';
import { createAccountingStore } from './accounting-store.mjs';
import { accountingPath, accountingDashboard, accountingChart } from './accounting-views.mjs';

const root=accountingPath;
const finance=user=>canAccessFinance(user)&&workspaceWide(user);
const manage=user=>canConfigureFinance(user)&&workspaceWide(user)&&Boolean(user.is_admin||user.email_verified_at);
const guarded=fn=>(req,res,next)=>fn(req.user)?next():res.sendStatus(403);
const withLines=body=>{
  const lines=[];
  for (let i=0;i<6;i++) if (body['code'+i]||body['line'+i]) lines.push({
    code:body['code'+i],amount:body['line'+i],
    description:body['description'+i],taxable:body['taxable'+i]==='yes'
  });
  return {...body,lines:JSON.stringify(lines)};
};
export function registerAccounting(app,{origin,privatePage,protectedWrite,config=qboSandboxConfig(origin),
  store=createAccountingStore({config,api:qboClient(config)}),csv=accountingCsv}){
  app.use(root,privatePage,guarded(finance),(req,res,next)=>{
    res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'});
    next();
  });
  const sameOrigin=(req,res,next)=>req.get('Origin')===origin?next():res.sendStatus(403);
  const render=async(req,res,note)=>res.page('Accounting',accountingDashboard(req.user,await store.dashboard(req.user.org_id),manage(req.user),note));
  const fail=(err,req,res)=>{
    if (!err.accounting) throw err;
    return render(req,res.status(422),err.message);
  };
  const write=(path,owner,fn)=>app.post(root+'/'+path,sameOrigin,protectedWrite,guarded(owner?manage:finance),async(req,res)=>{
    try {
      const result=await fn(req,res);
      if (res.headersSent) return;
      return result?render(req,res,result):res.redirect(303,root);
    } catch(error) {return fail(error,req,res);}
  });
  app.get(root,(req,res)=>render(req,res));
  app.get(root+'/chart',guarded(manage),async(req,res)=>{
    try {return res.page('QuickBooks chart',accountingChart(await store.catalog(req.user.org_id)));}
    catch(error) {return fail(error,req,res);}
  });
  app.get(root+'/export.csv',async(req,res)=>{
    try {
      const file=await csv(req.user.org_id,req.query);
      return res.attachment(file.name).type('text/csv').send(file.content);
    } catch(error) {return fail(error,req,res);}
  });
  write('connect',true,async(req,res)=>{
    const target=await store.oauthStart(req.user);
    return res.page('Connect QuickBooks sandbox',`<section class="section narrow"><h1>Connect QuickBooks sandbox</h1>
      <p>Choose the company that belongs to this workspace in Intuit.</p><a class="button" href="${e(target)}" rel="noreferrer">Continue to Intuit</a></section>`);
  });
  app.get(root+'/qbo/callback',guarded(manage),async(req,res)=>{
    try {
      await store.oauthFinish(req.user,req.query);
      return res.redirect(303,root);
    } catch(error) {return fail(error,req,res);}
  });
  write('disconnect',true,async req=>{await store.disconnect(req.user);});
  write('mode',true,async req=>{await store.configure(req.user,req.body);});
  write('mapping',true,async req=>{await store.setMap(req.user,req.body);});
  write('approve',true,async req=>{
    if (req.body.confirm!=='yes') throw accountingError('Confirm merchant approval before authorizing these mappings.');
    await store.approve(req.user,req.body.revision,validateMaps);
  });
  write('customer',true,async req=>{await store.bindCustomer(req.user,req.body.customer,req.body.remote);});
  write('manual',false,async req=>{await store.manualDocument(req.user,withLines(req.body));});
  write('invoice',false,async req=>{
    const result=await store.merchantInvoice(req.user,req.body);
    if (result.skipped) return 'Invoice staged. '+result.skipped+' captured payment(s) lack a processor reference or valid capture date for this invoice. Review before posting.';
  });
  write('refund',false,async req=>{await store.merchantRefund(req.user,withLines(req.body));});
  write('settlement',false,async req=>{
    const result=await store.settlement(req.user,req.body);
    if (result.staged) return 'Settlement matched and deposit and applicable costs were staged.';
    if (result.missing) return 'Reconciliation saved. Stage the linked payments and refunds before staging this deposit.';
    return 'Reconciliation saved. '+(result.status==='matched'?'Balances match.':'Review the settlement difference or unclassified entries.');
  });
  write('queue',true,async req=>{await store.queue(req.user,req.body.document);});
  write('recover',true,async req=>{await store.recover(req.user,req.body.document,req.body.remote);});
}
