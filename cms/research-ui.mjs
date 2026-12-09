import { buildEmailPrompt, categories, contactContext, portalVoice, researchQueries, safeHttp, saveResearch, searchContact } from './contact-research.mjs';

export function researchUi(db,{e,text,input,select,formStart,list,reply,redirect,notFound,projectNav}) {
  const area=(label,name,value='',readonly=false)=>`<label>${label}<textarea name="${name}" ${readonly?'readonly rows="17"':''}>${e(value)}</textarea></label>`;
  const submit=label=>`<button>${label}</button></form>`;
  const key=()=>process.env.CMS_BRAVE_SEARCH_KEY;
  function researchPage(res,project,session,contact,results=[]) {
    const root='/p/'+project;
    const path=root+'/contacts/'+contact.owner.id+'/research';
    const searches=researchQueries(contact).map(row=>{
      const url=new URL('https://www.google.com/search');
      url.searchParams.set('q',row.query);
      return `<a href="${e(url.href)}" target="_blank" rel="noopener noreferrer">${e(row.label)}</a>`;
    });
    const recordForm=formStart(path,session.csrf)+input('Source title','title')+input('HTTPS source URL','url')+
      select('Category','category',categories)+select('Status','status',['candidate','verified'])+
      area('Business finding and why it matters','note')+submit('Save finding');
    return reply(res,200,'Research '+contact.owner.name,projectNav(project)+
      `<p><a href="${root}/emailprompt?owner=${contact.owner.id}">Write an email prompt for this contact</a></p>`+
      '<h2>Linked businesses</h2>'+list(contact.centers.map(row=>`<a href="${root}/centers/${row.id}">${e(row.name)}</a> · ${e(row.city)}, ${e(row.region)}`))+
      '<h2>Research public business information</h2>'+list(searches)+
      (key()?formStart(path,session.csrf)+'<input type="hidden" name="action" value="search">'+submit('Run web research'):'')+
      results.map(group=>`<h3>${e(group.label)}</h3>`+(group.error?'<p>Search temporarily unavailable.</p>':list(group.items.map(item=>
        `<a href="${e(item.url)}" target="_blank" rel="noopener noreferrer">${e(item.title)}</a><br>${e(item.description)}`)))).join('')+
      '<p>Confirm the business and professional role before marking a finding verified. Saved verified findings can inform email prompts.</p>'+
      '<h2>Findings</h2>'+list(contact.research.map(row=>
        `<strong>${e(row.category)}</strong> · ${e(row.status)} · <a href="${e(row.url)}" target="_blank" rel="noopener noreferrer">${e(row.title)}</a><br>
          ${e(row.note)} <small>Checked ${e(row.checked_at.slice(0,10))}</small>`))+'<h2>Add or update a finding</h2>'+recordForm);
  }
  async function research(res,project,id,session,form) {
    const context=contactContext(db,project,id);
    if (!context) return notFound(res);
    if (!form) return researchPage(res,project,session,context);
    if (text(form,'action')==='search') {
      if (!key()) return reply(res,503,'Web search unavailable','<p>Open a public search link from the research page.</p>');
      return researchPage(res,project,session,context,await searchContact(context,key()));
    }
    try {
      saveResearch(db,project,context.owner.id,session.email,{
        url:text(form,'url',1000),title:text(form,'title'),note:text(form,'note',1400),category:text(form,'category'),status:text(form,'status'),
      });
    } catch(error) {
      if (error.code) throw error;
      return reply(res,422,'Check the finding','<p>'+e(error.message)+'</p>');
    }
    return redirect(res,'/p/'+project+'/contacts/'+id+'/research');
  }

  function prompt(res,url,project,session,form) {
    const path='/p/'+project+'/emailprompt';
    const config=portalVoice(db,project);
    const owner=form?text(form,'owner'):url.searchParams.get('owner')||'';
    const contact=owner?contactContext(db,project,owner):null;
    if (owner&&!contact) return notFound(res);
    const templateId=url.searchParams.get('template');
    const template=templateId?db.prepare('SELECT subject,body FROM message_templates WHERE project=? AND id=?').get(project,templateId):null;
    if (templateId&&!template) return notFound(res);
    if (form&&text(form,'action')==='voice') {
      const portal=text(form,'portal',1000), voice=text(form,'voice',1600), offers=text(form,'offers',4000);
      const checked=safeHttp(portal);
      if (!checked||!voice||!offers) return reply(res,422,'Check portal settings','<p>Enter a public HTTPS portal URL, voice, and offerings.</p>');
      db.prepare(`INSERT INTO portal_voice VALUES(?,?,?,?) ON CONFLICT(project) DO UPDATE SET
        portal=excluded.portal,voice=excluded.voice,offers=excluded.offers`).run(project,checked,voice,offers);
      return redirect(res,path);
    }
    const goal=form?text(form,'goal',800):'';
    const draft=form?text(form,'draft',4000):template?template.subject+'\n\n'+template.body:'';
    const choices=db.prepare('SELECT id,name FROM owners WHERE project=? ORDER BY name,id LIMIT 150').all(project);
    if (contact&&!choices.some(row=>row.id===contact.owner.id)) choices.unshift(contact.owner);
    const choose=`<label>Contact<select name="owner"><option value="">General audience</option>
      ${choices.map(row=>`<option value="${row.id}"${String(row.id)===owner?' selected':''}>${e(row.name)} · #${row.id}</option>`).join('')}</select></label>`;
    return reply(res,200,'Email writing prompt',projectNav(project)+
      '<p>Copy the generated prompt into your writing assistant. Review the draft before sending.</p>'+
      formStart(path,session.csrf)+choose+area('Goal or next step','goal',goal)+area('Existing email draft or template','draft',draft)+submit('Build prompt')+
      area('Copy this prompt','prompt',buildEmailPrompt(db,project,{contact,goal,draft}),true)+
      '<details><summary>Edit project portal voice and offerings</summary>'+formStart(path,session.csrf)+
      '<input type="hidden" name="action" value="voice">'+`<label>Portal URL<input name="portal" value="${e(config.portal)}" required></label>`+
      area('Voice and words to use','voice',config.voice)+area('Offerings and source links','offers',config.offers)+submit('Save project voice')+'</details>');
  }
  return {research,prompt};
}
