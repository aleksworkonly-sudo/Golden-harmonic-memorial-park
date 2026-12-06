'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {accountFixture}=require('./fixture');
const {reviewFixture}=require('../payments/review-fixture');
const {createDeliveryService,afterPayment}=require('../../lib/accounts/delivery');
const {createAccountHandler}=require('../../lib/accounts/http');
const {createReviewHandler}=require('../../lib/payments/review-http');
const {deliveryHelp}=require('../../lib/accounts/delivery-status');
const options=f=>({db:f.db,auth:f.auth,env:f.env,now:f.now});
const link=async()=> 'https://park.example.test/account-activate.html?oobCode=PRIVATE_LINK';
function environment(t,env){for(const [key,value] of Object.entries(env)){
  const previous=process.env[key];process.env[key]=value;
  t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
}}
async function call(handler,body){
  const req={method:'POST',body,socket:{remoteAddress:'127.0.0.1'},headers:{origin:'https://park.example.test','content-type':'application/json',authorization:'Bearer admin'}};
  const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
  await handler(req,res);return res;
}

test('actual manual approval HTTP sends the approved buyer invitation after commit and only once on replay',async t=>{
  const f=reviewFixture(),env={PAYMENT_ACCESS_ENABLED:'true',PAYMENT_REVIEW_ENABLED:'true',PAYMENT_ACCESS_ORIGIN:'https://park.example.test',
    PAYMENT_ACCESS_RATE_SECRET:'synthetic-rate-secret-at-least-32-characters',BREVO_API_KEY:'test',SENDER_EMAIL:'office@example.test',
    ACCOUNT_ACCESS_ENABLED:'true',ACCOUNT_INVITES_ENABLED:'true',ACCOUNT_EMAIL_DISPATCH_ENABLED:'true',
    ACCOUNT_INVITE_POLICY:'positive_credit',ACCOUNT_LAUNCH_AT:'2026-01-01T00:00:00Z'};
  environment(t,env);
  const saved=await f.core.submit(f.guest,await f.command());
  f.db.put('accountPaymentEvents/older-unrelated',{state:'queued',source:{kind:'presale',id:'missing'}});
  const sent=[];
  const handler=createReviewHandler({env,services:()=>f,accountDelivery:opts=>afterPayment({...opts,link,send:async message=>{
    assert.equal(f.db.count('receipts'),1,'Credit must already be committed before sending');
    assert.equal(f.db.read('payments/'+saved.paymentId).status,'verified');
    sent.push(message);return {state:'accepted',messageId:'test-id'};
  }})});
  const command=f.decision(saved),first=await call(handler,{action:'decide',command});
  assert.equal(first.code,200,JSON.stringify(first.body));assert.equal(sent.length,1);
  assert.equal(sent[0].to,f.db.read('presaleApplications/PS-0001').email.toLowerCase());
  assert.match(sent[0].text,/verify your email and choose a password/);
  const second=await call(handler,{action:'decide',command});
  assert.equal(second.code,200);assert.equal(second.body.receiptId,first.body.receiptId);assert.equal(sent.length,1);
  assert.equal(f.db.read('accountPaymentEvents/older-unrelated').state,'queued');
  assert.equal(JSON.stringify([...f.db.records]).includes('PRIVATE_LINK'),false);
});

test('receipt-targeted delivery is safe under concurrent approval recovery and preserves account claim',async()=>{
  const f=await accountFixture(),sent=[];
  const opts={...options(f),receiptId:f.receipt.receiptId,link,send:async message=>{sent.push(message);return {state:'accepted'};}};
  await Promise.all([afterPayment(opts),afterPayment(opts)]);
  assert.equal(sent.length,1);assert.equal(f.db.count('accountInvitations'),1);
  const invite=f.db.read('accountInvitationSources/'+f.key).inviteId;
  await f.claims.complete('buyer',invite,true);
  assert.equal(f.db.read('portalAccess/'+f.key).status,'active');
  assert.equal(f.db.count('receipts'),1);
  assert.equal((await afterPayment(opts)).state,'already_active');assert.equal(sent.length,1);
});

test('known Firebase failure records an actionable link error, never uncertain email or raw error content',async()=>{
  const f=await accountFixture();let sends=0;
  const result=await afterPayment({...options(f),receiptId:f.receipt.receiptId,
    link:async()=>{throw Object.assign(Error('PRIVATE_LINK secret credential'),{code:'auth/unauthorized-continue-uri'});},send:async()=>{sends++;}});
  assert.equal(result.state,'failed');assert.equal(result.failureCode,'auth/unauthorized-continue-uri');assert.equal(sends,0);
  const id=f.db.read('accountInvitationSources/'+f.key).inviteId,event=f.db.read('accountDeliveryEvents/'+id);
  assert.equal(event.failureStage,'link');assert.match(deliveryHelp(event,{enabled:true,invites:true,dispatch:true}),/authorized domains/);
  assert.equal(JSON.stringify([...f.db.records]).includes('secret credential'),false);
  assert.equal(f.db.count('receipts'),1);
});

test('link timeout is retryable before email submission and a later explicit resend recovers',async()=>{
  const f=await accountFixture(),i=await f.issue();let sends=0;
  const service=createDeliveryService({...options(f),linkTimeoutMs:5,link:()=>new Promise(()=>{}),send:async()=>{sends++;}});
  assert.equal((await service.dispatch(i.inviteId)).state,'retry');assert.equal(sends,0);
  assert.equal(f.db.read('accountDeliveryEvents/'+i.inviteId).failureCode,'LINK_TIMEOUT');
  f.advance(61000);
  const recovered=createDeliveryService({...options(f),link,send:async()=>{sends++;return {state:'accepted'};}});
  await recovered.resend(i.inviteId,{uid:'admin'});
  assert.equal((await recovered.dispatch(i.inviteId)).state,'accepted');assert.equal(sends,1);
  assert.equal(f.db.read('accountDeliveryEvents/'+i.inviteId).failureCode,null);
});

test('email transport uncertainty is not automatically resent and never changes the payment',async()=>{
  const f=await accountFixture();let sends=0;
  const opts={...options(f),receiptId:f.receipt.receiptId,link,send:async()=>{sends++;throw Error('PRIVATE provider failure');}};
  const result=await afterPayment(opts);assert.equal(result.state,'uncertain');assert.equal(result.failureCode,'EMAIL_UNCERTAIN');
  await afterPayment(opts);assert.equal(sends,1);assert.equal(f.db.count('receipts'),1);
  const id=f.db.read('accountInvitationSources/'+f.key).inviteId;
  assert.equal(f.db.read('accountDeliveryEvents/'+id).failureStage,'email');
});

test('disabled dispatch, missing eligibility and transient database errors never send or undo payment',async()=>{
  const f=await accountFixture();let sends=0;
  const opts={...options(f),receiptId:f.receipt.receiptId,link,send:async()=>{sends++;return {state:'accepted'};}};
  assert.equal((await afterPayment({...opts,receiptId:'missing'})).state,'not_eligible');
  assert.equal((await afterPayment({...opts,env:{...f.env,ACCOUNT_EMAIL_DISPATCH_ENABLED:'false'}})).state,'disabled');
  f.db.runTransaction=async()=>{throw Error('database unavailable');};
  assert.equal((await afterPayment(opts)).state,'queued');assert.equal(sends,0);assert.equal(f.db.count('receipts'),1);
});

test('Brevo rejection diagnostics and Firebase action settings are captured without leaking responses',async t=>{
  const f=await accountFixture(),i=await f.issue(),original=global.fetch;
  t.after(()=>{global.fetch=original;});
  let requests=0;
  global.fetch=async(url,opts)=>{requests++;assert.equal(JSON.parse(opts.body).to[0].email,f.input.email);return {status:401,ok:false};};
  const auth={...f.auth,generateSignInWithEmailLink:async(email,settings)=>{
    assert.equal(email,f.input.email);assert.equal(settings.handleCodeInApp,true);
    const url=new URL(settings.url);assert.equal(url.pathname,'/account-activate.html');assert.equal(url.searchParams.get('invite'),i.inviteId);
    return link();
  }};
  const service=createDeliveryService({...options(f),auth});
  const outcome=await service.dispatch(i.inviteId);assert.equal(outcome.state,'failed');assert.equal(outcome.failureCode,'EMAIL_AUTH');assert.equal(requests,1);
});

test('admin support shows safe diagnostics and explicit resend recovers a legacy uncertain attempt',async()=>{
  const f=await accountFixture(),i=await f.issue();
  f.db.put('accountDeliveryEvents/'+i.inviteId,{inviteId:i.inviteId,state:'uncertain',attempts:1,createdAt:f.now()-61000,updatedAt:f.now()-61000});
  let sends=0;
  const handler=createAccountHandler({...options(f),services:()=>f,link,send:async()=>{sends++;return {state:'accepted'};}});
  const before=await call(handler,{action:'admin_status',source:f.source});
  assert.equal(before.code,200);assert.match(before.body.deliveryHelp,/earlier attempt/);
  const retry=await call(handler,{action:'admin_resend',source:f.source});assert.equal(retry.code,200);assert.equal(sends,1);
  const after=await call(handler,{action:'admin_status',source:f.source});assert.equal(after.body.delivery,'accepted');
  assert.match(after.body.deliveryHelp,/does not guarantee/);
});
