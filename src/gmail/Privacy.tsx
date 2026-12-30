export default function Privacy() {
  return <main className="workspace mail-privacy">
    <a href="/dues">Back to TallyBack</a>
    <h1>TallyBack privacy</h1>
    <p>TallyBack uses your verified mobile number and profile to show shared dues, splits, corrections and payment history. Saved contacts are private to your account. A due and its attachments are available to its two participants. Enabled split links can show member names, amounts and payment status to anyone with the link.</p>
    <h2>Optional Gmail access</h2>
    <p>Open your profile picture and choose Connect Gmail. Payment suggestions appear on Dues. Gmail read-only permission allows reading messages and attachments across your mailbox. TallyBack looks for recent transaction alerts from supported banks, up to 300 messages from the last 30 days. It cannot send, edit or delete mail.</p>
    <p>Matching runs in the current tab. It checks sender authentication, reads rupee amounts and compares names against your contacts and ledger participants. A local classifier and, when available, the browser’s installed language model help filter everyday spending. These suggestions can be wrong. Check the original alert, bank records and mobile number before sharing.</p>
    <p>Supported senders include selected domains of HDFC, ICICI, Axis, SBI, Kotak, IndusInd, YES Bank, IDFC FIRST, Federal Bank, Bank of Baroda, Canara, PNB, Union Bank and AU. Unsupported formats, ambiguous amounts, missing names and transfers identified only by a payment handle may be missed.</p>
    <h2>What stays and what is shared</h2>
    <p>Google tokens, email address and private suggestions stay in memory. We do not send mail to an AI service, use it to train models, use it for advertising or sell it. We store a private fingerprint, decision and timestamp in Firebase when you skip or add a suggestion so it does not reappear on other devices.</p>
    <p>When you confirm, the selected payment details and the image you preview go to Firebase and are shared with the other participant. When the message contains one recognized payment image, review it for sensitive information or switch to the redacted excerpt. Otherwise TallyBack renders a redacted excerpt as an image. This excerpt is not a bank receipt. Shared records remain after disconnecting Gmail.</p>
    <h2>Control and deletion</h2>
    <p>Choose Manage Gmail in your profile menu to disconnect or <a href="https://myaccount.google.com/connections">remove TallyBack access at Google</a>. Reloading or signing out clears the tab’s connection. Only disconnecting or removing access at Google revokes the grant. Delete unused contacts and eligible dues in Dues. Payments with history are retained for both parties. For account and data deletion requests use the support address shown on the Google consent screen. Never include a verification code, bank statement or payment image.</p>
    <p>TallyBack’s use and transfer of information received from Google APIs will adhere to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>
  </main>
}
