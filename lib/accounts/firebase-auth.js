'use strict';
const { requireCondition } = require('./errors');
function createActionLink(auth,origin) {
  let valid=false;
  try {const url=new URL(origin);valid=url.protocol==='https:' && url.origin===origin;}catch(_){}
  requireCondition(valid,'ACCOUNT_CONFIG','Account origin is invalid.',503);
  return (email,inviteId)=>auth.generateSignInWithEmailLink(email,{handleCodeInApp:true,
    url:`${origin}/account-activate.html?invite=${encodeURIComponent(inviteId)}`});
}
module.exports={createActionLink};
