export const campaign='us-laundry-payments-2026-12';
export const mailbox='gabe@4dfw.biz';
export const subject='US Distribution and Embedded Payments Partnership — Commercial Laundry and Vending';
// Email entries are published sales or partnership routes. Blank entries require the linked inquiry form.
export const targets=[
 ['payroc','Payroc',1,'payroc-integrations@payroc.com','https://docs.payroc.com/guides/testing/funding-instructions','Payroc’s embedded merchant boarding and certified unattended device options'],
 ['nmi','NMI',1,'sales@nmi.com','https://support.nmi.com/hc/en-gb/requests/new','NMI Merchant Sign-up, Direct Connect and gateway reseller economics'],
 ['finco','FinCo Payments',1,'yourconsultant@fincopayments.com','https://fincopayments.com/contact','interchange-plus comparisons and which acquirer, processor and gateway would serve unattended laundry'],
 ['wevend','WeVend',1,'sales@wevend.com','https://www.wevend.com/resources/contact-us/','PayPro Max and the hardware/firmware matrix for MDB, pulse and RS-232 retrofits'],
 ['fiserv','Fiserv',1,'integratedpayments@fiserv.com','https://www.fiserv.com/content/dam/fiserv-ent/final-files/marketing-collateral/other-marketing-collateral/tsg-fiserv-white-paper-1025.pdf#page=8','Fiserv integrated payments and the distinction between Fiserv acquiring and Clover program terms'],
 ['elavon','Elavon',1,'','https://www.elavon.com/contact-us/partnership-opportunities.html','Converge and Elavon’s ISV boarding, terminal certification and partner program'],
 ['worldpay','Worldpay',1,'','https://platforms.worldpay.com/get-started/','Worldpay for Platforms, direct merchant settlement and unattended certification'],
 ['adyen','Adyen',1,'','https://www.adyen.com/contact/sales','Adyen for Platforms onboarding, volume eligibility and unattended terminals'],
 ['stripe','Stripe Connect',1,'','https://stripe.com/contact/sales','Stripe Connect direct charges, embedded onboarding and supported unattended Terminal configurations'],
 ['global-payments','Global Payments',1,'','https://www.globalpayments.com/partners','ISV onboarding pathways, unattended processing and US partner economics'],
 ['usaepay','USAePay',1,'resellers@usaepay.com','https://help.usaepay.com/merchant/resources/points-of-access/','gateway reseller terms, processor compatibility and portability within the NMI portfolio'],
 ['payrange','PayRange',2,'sales@payrange.com','https://payrange.com/about/contact-us/','BluKey installations, licensed hardware, service plan fees and serial or pulse laundry fitment'],
 ['nayax','Nayax',2,'ussales@nayax.com','https://shop.nayax.com/usa_en/faq','US unattended hardware, MDB and pulse harnesses and settlement reporting'],
 ['cantaloupe','Cantaloupe',2,'info@cantaloupe.com','https://getmore.cantaloupe.com/vendor/index.html','Engage equipment and the laundry pilot’s certified terminal and harness fitments'],
 ['kiosoft','KioSoft',2,'sales@kiosoft.com','https://kiosoft.com/wp-content/uploads/2025/06/FMB-Laundry-Case-Study-Mar-10-2025.pdf#page=8','CleanPay hardware, installed costs and processor and machine compatibility'],
 ['fascard','FasCard / Card Concepts',2,'sales@laundrycard.com','https://www.laundrycard.com/wp-content/uploads/LaundryCard-Info-Card.pdf#page=2','FasCard retrofit readers, control boards, reselling and reporting'],
 ['esd','ESD',2,'sales@esdcard.com','https://esdcard.com/electronic-payment-systems/','laundry card and hybrid payment systems and machine-specific retrofit requirements'],
 ['spyderwash','Setomatic / SpyderWash',2,'sales@setomaticsystems.com','https://play.google.com/store/apps/details?gl=us&id=com.setomatic.spyderwash','SpyderWash EMV retrofits, processor arrangements and current partner program'],
 ['castles','Castles Technology',3,'sales@castech.com.tw','https://www.castlestech.com/wp-content/uploads/2024/09/Castles-ESG-Report_v7_0924.pdf#page=5','North American distribution, unattended terminals and processor certification'],
 ['id-tech','ID TECH',3,'sales@idtechproducts.com','https://idtechproducts.com/wp-content/uploads/2025/06/VP6825_Datasheet_v06.13.25.pdf#page=2','VP6825 and unattended payment modules with certified acquirer combinations'],
 ['pax','PAX Technology',3,'sales@pax.us','https://faqs.pax.us/wp-content/uploads/2022/02/Simple_Register_UserGuide_v1.0_11-20-2020.pdf#page=58','US distribution, unattended equipment and PAXSTORE device provisioning'],
 ['ingenico','Ingenico',3,'partnerin.onboarding@ingenico.com','https://ingenico.com/sites/default/files/2025-02/PartnerIN_%20ProgramGuide_NORTH_AMERICA_%20FEB25.pdf#page=5','North American PartnerIN distribution and self-service devices'],
 ['verifone','Verifone',3,'','https://www.verifone.com/en-us/contact/contact-us','North American unattended terminals, partner catalog and reprovisioning'],
 ['newland','Newland Payment Technology',3,'pos@newlandnpt.com','https://www.newlandnpt.com/support.html/','US distribution of unattended devices, interfaces and certified payment integrations'],
 ['laundroworks','Laundroworks',2,'info@laundroworks.com','https://laundroworks.com/become-distributor','US distribution for serial laundry devices, MDB vending compatibility and merchant reporting'],
 ['paycomplete','PayComplete',3,'info@paycomplete.com','https://paycomplete.com/request-a-demo/','PayConnect systems, US unattended distribution and integration for small-ticket equipment']
];

export function outreachBody([,name,priority,,,focus]) {
  const request=priority===3?
    'Please send your US distribution or OEM program, wholesale and suggested retail prices, minimums, evaluation-unit terms, warranties, shipping and drop-shipping options, private labeling, and volume breaks at 10, 25, 50, 100, 250, 500 and 1,000 units. Please include the model and firmware list, country of manufacture, certifications, MDB, pulse, serial/RS-232/RS-485, Ethernet, Wi-Fi, Bluetooth, NFC and LTE support, exact laundry/vending harnesses, and eligible processors and reprovisioning terms.':
    'For applicable US pricing, please provide wholesale interchange-plus and small-ticket examples at $1, $2, $3, $5, $8, $10, $15, $20, $50 and $100, including fixed and percentage fees by debit, credit, commercial, contactless, card-present, online and ACH. Please itemize minimums, authorization, gateway, PCI, settlement, chargeback, refund, monthly account, terminal and cellular fees and termination costs.';
  const more=priority===3?
    'If you also offer acquiring or embedded payments, please include wholesale and small-ticket pricing, merchant settlement, and any recurring processing opportunity.':
    'Please include compatible hardware models and certifications, exact interface and harness fitment, resale price breaks at 10, 25, 50, 100, 250, 500 and 1,000 units, sample pricing, warranty, return and reprovisioning options.';
  return `Hello ${name} team,

We’re developing LaundroCat, a Texas-based US equipment management, aftermarket parts and commercial laundry services platform for laundry and vending operators. We’re evaluating ${focus}.

${request}

${more}

Could you share your referral, reseller, distributor, ISO, ISV or white-label options? Please include permitted markups, referral and hardware commissions, residuals and vesting, merchant portfolio ownership and portability, quotas, exclusivity, geography and support. Can a platform offer competing processors?

Please point us to merchant onboarding and checkout APIs, SDKs, test access and secure sandbox provisioning, tokenization and recurring payments, refunds/disputes, device provisioning and telemetry, QuickBooks and CSV reconciliation, and whether our organization, location, equipment, customer, order and invoice IDs can round-trip in transactions, webhooks and settlement reports.

Who handles US partnerships for this use case? We’d appreciate an introduction, application requirements and sample commercial terms. This is an initial inquiry.

Thank you,
Gabe Chambers
LaundroCat
gabe@4dfw.biz`;
}
