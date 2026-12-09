import { pool, transaction } from '../db.mjs';
import { feeKinds, topics } from '../payment-research.mjs';
import { observedOn, providers } from './payment-research-data.mjs';

try {
  await transaction(async connection=>{
    const execute = async (sql,args) => (await connection.execute(sql,args))[0];
    for (const [index,p] of providers.entries()) {
      await execute(`INSERT INTO payment_providers(slug,name,corporate_info,website,focus,priority,stage)
        VALUES(?,?,?,?,?,?,'outreach') ON DUPLICATE KEY UPDATE slug=VALUES(slug)`,
      [p.slug,p.name,p.corporate,p.website,p.focus,index+1]);
      const [{id}] = await execute('SELECT id FROM payment_providers WHERE slug=?',[p.slug]);
      const sources = {contact:['Official contact and company information',p.contact[0]], ...p.sources};
      const sourceIds = {};
      for (const [key,[title,url]] of Object.entries(sources)) {
        await execute(`INSERT INTO payment_research_sources(provider_id,source_key,title,url,observed_on)
          VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE source_key=VALUES(source_key)`,[id,key,title,url,observedOn]);
        const [source] = await execute('SELECT id FROM payment_research_sources WHERE provider_id=? AND source_key=?',[id,key]);
        sourceIds[key] = source.id;
      }
      await execute(`INSERT INTO payment_contacts(provider_id,source_id,role,email,phone,contact_url)
        VALUES(?,?,'Sales and partnership inquiries',?,?,?) ON DUPLICATE KEY UPDATE role=VALUES(role)`,
      [id,sourceIds.contact,p.contact[1]??null,p.contact[2]??null,p.contact[0]]);
      for (const [topic,[key,detail]] of Object.entries({corporate:['contact',p.corporate],...p.findings})) {
        await execute(`INSERT INTO payment_provider_findings(provider_id,topic,source_id,status,detail)
          VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE topic=VALUES(topic)`,
        [id,topic,sourceIds[key],topic==='corporate'?'verified':'partial',detail]);
      }
      for (const topic of Object.keys(topics)) {
        const status = topic==='corporate'?'resolved':'drafted';
        const note = topic==='corporate'?null:'Included in the unsent Gmail partnership inquiry. Confirm missing or plan-specific terms.';
        await execute(`INSERT INTO payment_research_queue(provider_id,topic,status,notes) VALUES(?,?,?,?)
          ON DUPLICATE KEY UPDATE topic=VALUES(topic)`,[id,topic,status,note]);
      }
      for (const [program,key] of p.programs??[]) {
        await execute(`INSERT INTO payment_partnership_programs(provider_id,source_id,program_type,details)
          VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE program_type=VALUES(program_type)`,[id,sourceIds[key],program,p.findings.programs?.[1]??p.findings.white_label[1]]);
      }
      for (const [name,key,details,protocols] of p.hardware??[]) {
        await execute(`INSERT INTO payment_hardware(provider_id,source_id,name,details) VALUES(?,?,?,?)
          ON DUPLICATE KEY UPDATE name=VALUES(name)`,[id,sourceIds[key],name,details]);
        const [hardware] = await execute('SELECT id FROM payment_hardware WHERE provider_id=? AND name=?',[id,name]);
        for (const protocol of protocols) await execute(`INSERT INTO payment_supported_interfaces(provider_id,hardware_id,source_id,protocol,scope)
          VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE protocol=VALUES(protocol)`,[id,hardware.id,sourceIds[key],protocol,details]);
      }
      for (const [name,channel,card,source,rates] of p.plans??[]) {
        const [existing] = await execute('SELECT id FROM payment_processing_plans WHERE provider_id=? AND name=?',[id,name]);
        if (existing) continue;
        const result = await execute(`INSERT INTO payment_processing_plans(provider_id,source_id,name,basis,channel,card_class)
          VALUES(?,?,?,'public',?,?)`,[id,sourceIds[source],name,channel,card]);
        for (const [kind,amount,key=source] of rates) {
          await execute(`INSERT INTO payment_fee_schedules(provider_id,plan_id,source_id,kind,unit,amount)
            VALUES(?,?,?,?,?,?)`,[id,result.insertId,sourceIds[key],kind,feeKinds[kind][1],amount]);
        }
      }
    }
  });
  console.log(`Seeded payment research for ${providers.length} providers.`);
} finally {
  await pool.end();
}
