const contact='<a href="mailto:gabe@4dfw.biz">gabe@4dfw.biz</a>';
const page=(title,body)=>`<article class="section narrow"><h1>${title}</h1>
<p>Effective <time datetime="2026-12-10">December 10, 2026</time></p>${body}</article>`;

export const termsPage=page('Terms of Use',`
<p>These terms apply to Laundry Center at laundry.center, including its equipment catalog, owner resources, workspace, and tools. By using Laundry Center, you agree to these terms. If you use a workspace for a business, you confirm that you are authorized to act for that business.</p>
<h2>Accounts and workspaces</h2>
<p>Provide accurate information, keep your credentials secure, and tell us if you suspect unauthorized access. Workspace owners control invitations and access to their workspace. Only upload information you are authorized to use and share. You retain ownership of your submissions and authorize Laundry Center to process them as needed to provide the features you use.</p>
<h2>Acceptable use</h2>
<p>Use the service lawfully. Do not impersonate others, access another person’s account without permission, interfere with the service, distribute harmful code, or use the site to send unsolicited messages or infringe others’ rights. We may restrict access to address misuse, security threats, or legal obligations.</p>
<h2>Catalog, estimates, and AI</h2>
<p>Catalog entries, AI answers, cost estimates, and business resources can be incomplete or outdated. Verify model and serial number, fit, service instructions, and safety requirements with the manufacturer or a qualified technician. Confirm fees, eligibility, prices, and terms with the relevant provider before making financial or operating decisions. The materials are general information and do not constitute legal, tax, financial, or safety advice.</p>
<h2>Paid plans and third parties</h2>
<p>Prices, billing intervals, and applicable fees are shown before purchase. Check the checkout terms before committing. Manage available subscription changes through your workspace billing controls or contact us. Third-party providers may apply their own terms to payments, equipment sales, financing, or laundry services. A quote request or estimate does not guarantee pricing, approval, availability, or delivery.</p>
<h2>Service availability and changes</h2>
<p>We may update or discontinue features. To the extent permitted by law, the service and its informational content are provided as available, without implied warranties. Nothing in these terms limits rights or remedies that cannot be waived under applicable law. If we revise these terms, we will post the current version here and update the effective date.</p>
<h2>Contact</h2>
<p>For account or terms questions, email ${contact}. See the <a href="/privacy">Privacy Policy</a> for how we handle information.</p>`);

export const privacyPage=page('Privacy Policy',`
<p>This policy explains how Laundry Center at laundry.center handles information when you browse the site, use an account or workspace, or submit a request.</p>
<h2>Information we handle</h2>
<ul>
<li><strong>Account and workspace details.</strong> We handle names, email addresses, login and security records, business and location details, invitations, and workspace permissions.</li>
<li><strong>Information you submit.</strong> Depending on the features you use, this can include equipment and service records, customer requests, correspondence, and documents or merchant statements you upload. Submit only information you are authorized to share and redact unnecessary sensitive details.</li>
<li><strong>Technical and security information.</strong> We use session cookies to keep you signed in and temporary cookies to complete authentication. We may handle IP addresses, request times, and other request information to operate the site, diagnose problems, and prevent abuse.</li>
</ul>
<h2>Google sign-in</h2>
<p>If you connect Google, Laundry Center requests OpenID Connect and email access. We receive your Google account identifier and email information, and store the identifier and your verified email when available to link and display the connection and authenticate future sign-ins. We do not request access to Gmail, Drive, or Google Contacts. We use Google user data for sign-in and connection management. We do not sell it, use it for advertising, or share it with advertisers. Our use of Google user data follows the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including its Limited Use requirements.</p>
<p>To remove the stored connection, sign in to Laundry Center with your password, then choose <strong>Disconnect Google</strong> in Account Security. You can also revoke access in your Google account settings. Revoking access at Google and removing the stored connection in Laundry Center are separate actions.</p>
<h2>LinkedIn sign-in</h2>
<p>If you choose to connect LinkedIn, we request OpenID Connect identity, basic profile, and email permissions. Laundry Center uses your LinkedIn account identifier and verified email, when available, to display and authenticate the connection. We do not post to LinkedIn on your behalf through this feature. To remove the connection, use <strong>Disconnect LinkedIn</strong> in Account Security. You may also revoke access in your LinkedIn settings.</p>
<h2>Apple sign-in</h2>
<p>If you connect Apple, Laundry Center uses your Apple account identifier and verified email, when available, to link and authenticate the connection. Apple may provide a private relay email if you choose Hide My Email. You can remove the connection in Laundry Center under <strong>Account Security</strong> and manage access separately in your Apple Account settings.</p>
<h2>How information is used and shared</h2>
<p>We use information to operate and secure the site, provide features you request, administer accounts and subscriptions, and respond to requests. Workspace data is available to members according to their permissions. We use service providers for functions such as hosting, account email and payment processing. When you choose to use a connected service, we share the information needed to carry out that request. AI features may send your question and relevant context to an AI provider to produce an answer. Please keep passwords, payment credentials, and unnecessary personal information out of prompts. We may disclose information when required by law or to respond to abuse or security incidents.</p>
<h2>Retention and requests</h2>
<p>Retention depends on the record and the feature. We keep information as needed to provide the service, manage security and disputes, and meet applicable recordkeeping obligations. You may contact us to request access, correction, or deletion of your personal information, or to ask about your choices. We may verify your identity before acting. Business workspace records may also need to be handled by the workspace owner. Some records may be retained where required by law or for legitimate security or recordkeeping purposes.</p>
<h2>Children and policy updates</h2>
<p>Laundry Center is intended for business users and is not directed to children under 13. We will update this page and its effective date when this policy changes.</p>
<h2>Contact</h2>
<p>For privacy questions or requests, email ${contact}.</p>`);
