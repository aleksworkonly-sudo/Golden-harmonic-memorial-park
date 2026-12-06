'use strict';
// Store only known codes, never provider messages, action URLs or credentials.
const HELP = {
  ACCOUNT_CONFIG:'Check PAYMENT_ACCESS_ORIGIN: it must be the exact HTTPS website origin with no trailing slash.',
  'auth/operation-not-allowed':'Enable Email/Password and Email link sign-in in Firebase Authentication.',
  'auth/unauthorized-continue-uri':'Add the website domain to Firebase Authentication authorized domains, then resend.',
  'auth/invalid-continue-uri':'Check the account activation callback and PAYMENT_ACCESS_ORIGIN.',
  'auth/insufficient-permission':'Check the server service account permissions for Firebase Authentication.',
  'auth/invalid-credential':'Check the server Firebase service-account credential and project.',
  'auth/project-not-found':'Check that the server Firebase credential belongs to the intended project.',
  'auth/invalid-email':'Verify the buyer email through the contact confirmation form.',
  'auth/invalid-dynamic-link-domain':'Check the Firebase email action-link domain configuration.',
  LINK_TIMEOUT:'Firebase link generation timed out before any email was sent. Retry delivery.',
  LINK_UNAVAILABLE:'Firebase could not generate the setup link. No email was sent; check Authentication configuration and retry.',
  EMAIL_CONFIGURATION:'Configure BREVO_API_KEY and SENDER_EMAIL in the deployed server environment.',
  EMAIL_AUTH:'The email provider rejected the credentials. Check the Brevo API key and sender configuration.',
  EMAIL_REJECTED:'The email provider rejected the message. Check the verified sender and transactional email settings in Brevo.',
  EMAIL_RATE_LIMIT:'The email provider rate limit was reached. Retry after the cooldown.',
  EMAIL_UNCERTAIN:'Email delivery could not be confirmed. Check Brevo transactional logs before resending; the original email may have been accepted.'
};
function linkFailure(error) {
  const code=Object.hasOwn(HELP,error?.code || '')?error.code:'LINK_UNAVAILABLE';
  return {state:['LINK_TIMEOUT','LINK_UNAVAILABLE'].includes(code)?'retry':'failed',failureCode:code,failureStage:'link'};
}
function deliveryHelp(event,config) {
  if(!config.enabled || !config.invites)return 'Account invitations are disabled or the launch policy is not configured.';
  if(!config.dispatch)return 'Account email sending is disabled. Enable ACCOUNT_EMAIL_DISPATCH_ENABLED and redeploy.';
  if(event?.state==='accepted')return 'The email provider accepted the setup email. Ask the buyer to check inbox and spam; acceptance does not guarantee inbox delivery.';
  const help=HELP[event?.failureCode];
  if(help)return help;
  if(event?.state==='uncertain')return 'An earlier attempt did not record its failure stage. Check Brevo logs, then resend once to obtain a current delivery result.';
  if(['queued','retry'].includes(event?.state))return 'Setup email is waiting to be sent. Resend here to attempt delivery now; the account worker also processes queued retries.';
  return '';
}
module.exports={linkFailure,deliveryHelp};
