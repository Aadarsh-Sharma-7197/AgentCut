import {test} from "node:test";
import assert from "node:assert/strict";
import {readinessCheck,validateProductionOrigin} from "./readiness.js";
import {getS3Config} from "./object-storage.service.js";

test("readiness coalesces checks and fails closed on timeout or rejection",async()=>{
  let calls=0;
  const ok=readinessCheck(async()=>{calls++;});
  assert.deepEqual(await Promise.all([ok(),ok()]),[true,true]);
  assert.equal(calls,1);
  assert.equal(await readinessCheck(async()=>{throw Error("offline");})(),false);
  assert.equal(await readinessCheck(()=>new Promise(()=>{}),20,5)(),false);
});
test("production origin requires exactly one secure origin",()=>{
  validateProductionOrigin("https://studio.example.org");
  for(const url of ["","http://example.org","https://example.org/","https://example.org/path"])
    assert.throws(()=>validateProductionOrigin(url));
});
test("role mode refuses to send credentials to custom endpoints",()=>{
  const env=process.env;
  try{
    process.env={S3_BUCKET:"local-test",S3_USE_AWS_CREDENTIAL_CHAIN:"1"};
    assert.equal(getS3Config().accessKeyId,undefined);
    process.env.S3_ENDPOINT="http://localhost:9096";
    assert.throws(()=>getS3Config());
    delete process.env.S3_ENDPOINT;
    process.env.S3_ACCESS_KEY_ID="dummy";
    assert.throws(()=>getS3Config());
  }finally{process.env=env;}
});
