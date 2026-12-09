const provider = (slug,name,corporate,website,contact,focus,sources,findings,extra={}) =>
  ({slug,name,corporate,website,contact,focus,sources,findings,...extra});

// Observation dates record when these public materials were checked. The pages do not specify rate start dates.
export const observedOn = '2026-12-09';
export const providers = [
  provider('payroc','Payroc','Payments platform and acquiring partner','https://payroc.com/',['https://partners.payroc.com/contact'],
    'Embedded payments and merchant boarding', {
      developer:['Payroc developer experience','https://payroc.com/solutions/developer-experience/'],
      api:['Payroc API reference','https://docs.payroc.com/api'],
      accounting:['Payroc Roc Terminal+ QuickBooks setup','https://support.payroc.com/en-US/core-products/roc-terminal-plus/web-portal-account-management/link-your-quickbooks-account-to-roc-terminal']
    },{
      programs:['developer','Embedded payment infrastructure for software partners. Ask for referral, reseller and ISO options separately.'],
      white_label:['developer','Branded embedded experiences are advertised. Obtain branding and merchant statement requirements.'],
      onboarding:['api','Merchant boarding endpoints are documented. Obtain eligibility, underwriting rules and partner approval.'],
      integrations:['api','Merchant boarding and payments API reference. Confirm refund, events and reporting access for our program.'],
      sandbox:['developer','Developer test access is advertised. Partner credentials and exact test scenarios are outstanding.'],
      quickbooks:['accounting','QuickBooks linking is documented for Roc Terminal+. Confirm settlement reconciliation and coverage for embedded mobile or unattended transactions.']
    },{programs:[['embedded','developer']]}),
  provider('nmi','NMI','Payments gateway and embedded commerce platform','https://www.nmi.com/',['https://go.nmi.com/nmi-talk-to-our-team'],
    'Embedded gateway and boarding', {
      branding:['NMI gateway features','https://docs.nmi.com/reference/nmi-gateway-features'],
      onboarding:['NMI Merchant Sign-up API','https://docs.nmi.com/reference/getting-started'],
      terminal:['NMI Direct Connect','https://docs.nmi.com/docs/direct-connect'],
      test:['NMI Pathfinder test gateway','https://support.nmi.com/hc/en-gb/articles/34312649393681-Getting-Started-with-the-NMI-Payment-Gateway'],
      partners:['NMI payments FAQ','https://www.nmi.com/resources/payments-101/faq/'],
      accounting:['NMI SyncPay end-of-life and Bill Connect guidance','https://support.nmi.com/hc/en-gb/articles/360033125292-Quickbooks-Sync-Pay-Installation']
    },{
      programs:['partners','Public materials discuss reseller and ISO relationships. Confirm acquiring and revenue options for our specific program.'],
      white_label:['branding','Gateway white-label controls are documented.'],
      onboarding:['onboarding','Sign-up API documents automated merchant review and status events. Country, MCC and contractual underwriting criteria are outstanding.'],
      integrations:['onboarding','Merchant Sign-up API and webhook statuses are documented. Confirm access with the partner team.'],
      sandbox:['test','Pathfinder provides gateway test access. Boarding credentials and unattended testing are outstanding.'],
      hardware:['terminal','Direct Connect documents EMV integration and certification dependencies. Obtain an approved US unattended hardware list.'],
      residuals:['partners','NMI describes reseller revenue sharing. The partner-specific calculation, vesting and payout amounts are outstanding.'],
      portability:['partners','NMI describes switching downstream processors while retaining data in the NMI vault. Cross-gateway migration and MID or contract portability require separate confirmation.'],
      quickbooks:['accounting','NMI ended SyncPay support March 31, 2026 and directs merchants to Bill Connect for QuickBooks and Xero. Confirm scope and price.']
    },{programs:[['white label','branding'],['reseller','partners'],['ISO','partners']]}),
  provider('finco','FinCo Payments','Austin, Texas payments consultancy working with processors','https://fincopayments.com/',
    ['https://fincopayments.com/contact'],'Low-ticket processing quote', {
      partners:['FinCo partnership information','https://fincopayments.com/partners']
    },{
      programs:['partners','Partnership channel advertised. Confirm whether FinCo can offer a referral or reseller arrangement and identify the actual processor and acquirer.'],
      card_rates:['partners','Request a processor-issued quote and fee schedule. Low cost remains a research hypothesis.']
    },{programs:[['partnership inquiry','partners']]}),
  provider('wevend','WeVend','Unattended payments and retrofit hardware provider with a Dover, Delaware sales office',
    'https://www.wevend.com/',['https://www.wevend.com/resources/contact-us/','sales@wevend.com','+1 877-909-2507 x1'],
    'Laundry retrofit compatibility', {
      terminal:['WeVend PayPro Max and supported interfaces','https://www.wevend.com/increase-revenue/']
    },{
      channels:['terminal','PayPro Max is marketed for unattended use including laundry.'],
      interfaces:['terminal','MDB, coin/pulse, RS-232 and USB are listed. Confirm per-machine harness, control board, firmware and country.'],
      hardware:['terminal','PayPro Max is co-developed with Castle Technologies. Request US acquiring certification by configuration.']
    },{hardware:[['PayPro Max','terminal','Unattended chip and contactless terminal. Confirm certification and wiring by configuration.',['MDB','Pulse','RS-232','USB']]]}),
  provider('payrange','PayRange','Mobile payment and unattended machine retrofit provider','https://payrange.com/',
    ['https://payrange.com/about/contact-us/','sales@payrange.com'],'Unattended laundry benchmark', {
      faq:['PayRange BluKey public FAQ','https://payrange.com/support/faqs/'],
      plans:['PayRange pricing plans','https://payrange.com/payrange-pricing-plans/']
    },{
      card_rates:['faq','The US BluKey FAQ lists an illustrative credit rate plus a PICS fee. Confirm current eligibility and plan-specific terms.'],
      hardware:['faq','FAQ advertises $59.95 promotional hardware and a $20 service bundle per device. Current licensed plans are quoted separately.'],
      contract:['plans','Published plans require a 24-month term, renew annually, and require at least 10 machines. Confirm early termination and return costs.'],
      recurring:['plans','Platform fees are assessed per machine and deducted weekly. Confirm the amount for the chosen plan.'],
      channels:['faq','Unattended mobile payments for supported machines.'],
      interfaces:['plans','MDB vending and serial or pulse laundry are listed. Confirm the specific BluKey harness and controls.']
    },{hardware:[['BluKey','plans','Mobile-payment module. MDB applies to vending. Serial and pulse apply to compatible laundry equipment.',['MDB','Pulse','Serial']]],plans:[
      ['BluKey US credit FAQ promotion','unattended','credit','faq', [['processing_percent',3.49],['processing_fixed',0.02],['hardware',79.95]]]
    ]}),
  provider('nayax','Nayax','Unattended commerce and payments provider','https://www.nayax.com/',
    ['https://www.nayax.com/contact-us/'],'Unattended terminal and retrofit', {
      protocols:['Nayax documented machine protocols','https://nayax-u.nayax.com/article/vending-machine-protocols-nayax-core-67963'],
      terminal:['Nayax VPOS Touch','https://www.nayax.com/solution/vpos-touch/']
    },{
      channels:['terminal','VPOS Touch is marketed for unattended equipment.'],
      interfaces:['protocols','Nayax documents MDB, pulse and Marshall for compatible configurations. Obtain a laundry fitment matrix.'],
      hardware:['terminal','VPOS Touch listed. Confirm US processor certification and exact retrofit harness.']
    },{hardware:[['VPOS Touch','terminal','Unattended contactless and cashless terminal. Confirm hardware protocol per order.',[]]]}),
  provider('cantaloupe','Cantaloupe','Self-service commerce and payments provider','https://www.cantaloupe.com/',
    ['https://www.cantaloupe.com/contact/'],'Unattended device comparison', {
      engage:['Engage installation guide','https://www.cantaloupe.com/wp-content/uploads/2024/11/Cantaloupe-Engage-Installation-Guide.pdf#page=6']
    },{
      hardware:['engage','Engage documented for unattended installation. Confirm certified hardware configurations and processor pairing.'],
      interfaces:['engage','Engage installation guide shows MDB wiring. Confirm laundry control board compatibility.'],
      channels:['engage','Unattended wired hardware.']
    },{hardware:[['Engage','engage','MDB install documented. Verify laundry fitment.',['MDB']]]}),
  provider('kiosoft','KioSoft','Laundry payment and management technology provider','https://kiosoft.com/',
    ['https://go.kiosoft.com/laundromat-payment-solutions/'],'Laundry hardware and payment bundle', {
      laundry:['KioSoft laundromat payment solutions','https://go.kiosoft.com/laundromat-payment-solutions/']
    },{
      channels:['laundry','Laundry payment solutions for self-service locations. Confirm equipment control-board and processor support.'],
      hardware:['laundry','Request the current CleanPay terminal and reader matrix, install prices and certified processor list.']
    }),
  provider('fascard','FasCard','Card Concepts, LLC lists its office in Addison, Illinois','https://www.laundrycard.com/',
    ['https://www.laundrycard.com/contact/','sales@laundrycard.com','+1 866-860-1660'],'Coin laundry retrofit', {
      brochure:['Card Concepts FasCard brochure','https://www.laundrycard.com/wp-content/uploads/NEW-2021-FasCard-Brochure.pdf']
    },{
      channels:['brochure','FasCard supports payment at compatible laundry machines.'],
      hardware:['brochure','Reader and kiosk hardware is marketed for laundry. Ask for current SKUs, certification and pricing.'],
      interfaces:['brochure','FasCard is marketed for existing coin laundry equipment. Confirm exact pulse, serial or MDB harness by machine.']
    }),
  provider('stripe','Stripe','Payments and financial infrastructure platform','https://stripe.com/',
    ['https://stripe.com/contact/sales'],'Online and platform pricing benchmark', {
      prices:['Stripe US public pricing','https://stripe.com/pricing?locale=en-US'],
      terminal_prices:['Stripe US Terminal public pricing','https://stripe.com/es-us/payments/pricing'],
      limits:['Stripe currency minimums','https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts'],
      connect:['Stripe Connect documentation','https://docs.stripe.com/connect'],
      terminal:['Stripe Terminal documentation','https://docs.stripe.com/terminal'],
      accounting:['Intuit Stripe Connector for QuickBooks Online','https://quickbooks.intuit.com/learn-support/en-us/help-article/manage-integrations/connect-manage-stripe-transactions-quickbooks/L10TzOVcN_US_en_US']
    },{
      programs:['connect','Connect supports platform payments. Negotiate any partner economics independently of public pricing.'],
      onboarding:['connect','Connect merchant onboarding is documented. Confirm connected-account configuration and underwriting for laundry.'],
      card_rates:['prices','Public domestic online card base rate. Terminal pricing and international card surcharges have separate schedules. Confirm any currency conversion and platform charges.'],
      minimum:['limits','Published minimum for USD card charges is $0.50.'],
      channels:['terminal','Online and in-person products are documented. Verify any unattended setup and reader certification separately.'],
      integrations:['connect','Connect API and event documentation are public.'],
      sandbox:['connect','Connect testing is documented. Confirm hardware availability for the required test setup.'],
      quickbooks:['accounting','Intuit documents its QuickBooks Online Stripe connector for sales, refunds and payouts. Confirm coverage for Connect accounts.']
    },{programs:[['embedded','connect']],plans:[
      ['US standard domestic cards','online','mixed','prices',[['processing_percent',2.9],['processing_fixed',0.30],['minimum_transaction',0.50,'limits']]],
      ['US Terminal domestic cards','attended','mixed','terminal_prices',[['processing_percent',2.7],['processing_fixed',0.05]]],
      ['US Terminal international cards without FX','attended','international','terminal_prices',[['processing_percent',4.2],['processing_fixed',0.05]]]
    ]}),
  provider('adyen','Adyen','Global payments and acquiring platform','https://www.adyen.com/',
    ['https://www.adyen.com/contact'],'Platform and enterprise acquiring benchmark',{
      pricing:['Adyen public payment method pricing','https://www.adyen.com/pricing/'],
      platform:['Adyen for Platforms documentation','https://docs.adyen.com/platforms/'],
      terminals:['Adyen terminal documentation','https://docs.adyen.com/point-of-sale/what-we-support/standalone/']
    },{
      programs:['platform','Platform payments and onboarding are documented. Request eligible partner model and terms.'],
      card_rates:['pricing','Fixed processing component plus payment-method fees. Interchange++ varies by card. Obtain a US schedule.'],
      onboarding:['platform','User onboarding and verification documented. Confirm contract, geography, underwriting and laundry use case.'],
      integrations:['platform','Platform APIs and webhooks documented.'],
      sandbox:['platform','Platform test flows are documented. Request appropriate access.']
    },{programs:[['embedded','platform']]}),
  provider('fiserv','Fiserv / Clover','Fiserv acquiring and Clover commerce platform','https://www.fiserv.com/',
    ['https://www.fiserv.com/en/about-fiserv/contact-us.html'],'Acquiring and attended hardware',{
      docs:['Clover integration development','https://docs.clover.com/dev/docs/integration-development'],
      sandbox:['Clover developer account and sandbox','https://docs.clover.com/dev/docs/developer-account-set-up-faqs']
    },{
      integrations:['docs','Clover developer integration documentation is public. Confirm separate Fiserv acquiring and boarding APIs.'],
      channels:['docs','Clover merchant integrations are documented. Confirm eligible unattended models and machine protocols.'],
      sandbox:['sandbox','Clover sandbox and test merchants are documented. Confirm whether separate acquiring access is required.']
    }),
  provider('elavon','Elavon','Merchant acquiring and processing provider','https://www.elavon.com/',
    ['https://www.elavon.com/contact-us.html'],'Acquiring and gateway comparison',{
      converge:['Elavon Converge API reference','https://developer.elavon.com/products/xml-api/v1/api-reference']
    },{
      integrations:['converge','Converge payment API documentation is public. Verify separate boarding, settlement and event capabilities.'],
      sandbox:['converge','Converge demo access is available on request. Confirm terminal test access.']
    }),
  provider('worldpay','Worldpay','Payment acquiring and platform payments provider','https://www.worldpay.com/',
    ['https://www.worldpay.com/en/contact-us'],'Acquiring and platform comparison',{
      api:['Access Worldpay API documentation','https://docs.worldpay.com/access/']
    },{
      integrations:['api','Access Worldpay payment API documentation is public. Confirm separate underwriting, terminal and platform APIs.'],
      sandbox:['api','Access test environment documented. Confirm credentials and product scope.']
    }),
  provider('laundroworks','Laundroworks','Mitech Integrated Systems Inc., Ontario, Canada','https://laundroworks.com/',
    ['https://laundroworks.com/general-faqs','info@laundroworks.com','+1 888-629-8620'],'Laundry-specific serial compatibility',{
      faq:['Laundroworks operator FAQ','https://laundroworks.com/general-faqs'],
      terms:['Laundroworks terms of service','https://laundroworks.com/terms-of-service']
    },{
      channels:['faq','Laundry card system and compatible vending peripherals. Confirm US acquiring arrangements.'],
      interfaces:['faq','Serial laundry support and MDB vending integration are documented. Confirm specific control-board compatibility.'],
      contract:['terms','Terms reference subscription form pricing. Obtain actual contract term and termination charges.'],
      integrations:['terms','Terms contemplate API access. Public endpoint and authentication details remain outstanding.']
    }),
  provider('spyderwash','Setomatic / SpyderWash','Setomatic Systems, Inc. lists a Boca Raton, Florida office',
    'https://www.setomaticsystems.com/', ['https://play.google.com/store/apps/details?gl=us&id=com.setomatic.spyderwash',
      'sales@setomaticsystems.com','+1 516-458-5517'], 'Unattended commercial laundry retrofit', {
      device:['SpyderWash EMV update device form','https://spyderwash.info/wp-content/uploads/Setomatic-SpyderWash-EMV-Update-Device-Authorization-Form.pdf'],
      contract:['Sample laundry processing agreement','https://spyderwash.info/wp-content/uploads/ePort-Connect-Laundry-Service-Agreement-for-Laundromat-2024.pdf']
    },{
      hardware:['device','SpyderWash documents an EMV device upgrade. Confirm applicable devices, certifications, installed pricing and current processors.'],
      channels:['contract','Published sample agreement describes unattended laundry and ePort Connect. Confirm the current acquiring arrangement.'],
      contract:['contract','Sample agreement describes transaction and annual location fees. Obtain the current merchant-specific terms.']
    })
];
