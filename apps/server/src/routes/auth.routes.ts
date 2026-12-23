import { Router, type Response, type RequestHandler } from "express";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { promisify } from "node:util";
import { MongoServerError, ObjectId } from "mongodb";
import { getDB } from "../config/db.js";

const derive = promisify(scrypt);
const cookie = "agentcut_session";
const duration = 14 * 24 * 60 * 60 * 1000;
const cookieOptions = () => ({ httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" });
interface Account { name: string; email: string; salt?: string; hash?: string; googleSubject?: string }
interface Session { digest: string; owner: ObjectId; expires: Date }
const accounts = () => getDB().collection<Account>("accounts");
const sessions = () => getDB().collection<Session>("sessions");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const sessionDigest = (header = "") => {
  const token = /(?:^|;\s*)agentcut_session=([a-f0-9]{64})(?:;|$)/.exec(header)?.[1];
  return token && digest(token);
};

export async function initAccounts() {
  await Promise.all([
    accounts().createIndex({ email: 1 }, { unique: true }),
    accounts().createIndex({ googleSubject: 1 }, { unique: true, sparse: true }),
    sessions().createIndex({ digest: 1 }, { unique: true }),
    sessions().createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
    getDB().collection("loginLimits").createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
    getDB().collection("projects").createIndex({ ownerId: 1, updatedAt: -1 })
  ]);
}

export const readSession: RequestHandler = async (req, res, next) => {
  try {
    const key = sessionDigest(req.headers.cookie);
    const session = key && await sessions().findOne({digest: key, expires: {$gt: new Date()}});
    const account = session && await accounts().findOne({_id: session.owner}, {projection: {name:1,email:1}});
    res.locals.user = account ? {id: account._id.toString(), name: account.name, email: account.email} : null;
    next();
  } catch (error) { next(error); }
};
export const requireAccount: RequestHandler = (req, res, next) => {
  if (!res.locals.user) { res.status(401).json({error:"Sign in to open your studio."}); return; }
  next();
};
export const authRouter = Router();
authRouter.get("/session", readSession, (_req,res) => res.json({data:res.locals.user}));
authRouter.post("/signout", async (req,res,next) => {
  try {
    const key = sessionDigest(req.headers.cookie);
    if (key) await sessions().deleteOne({digest:key});
    res.clearCookie(cookie,cookieOptions()).sendStatus(204);
  } catch(error) { next(error); }
});
const authenticate: RequestHandler = async (req,res,next) => {
  try {
    const signup = req.path === "/signup";
    const {name, email, password} = req.body ?? {};
    if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
        typeof password !== "string" || !password.length || password.length > 256 ||
        (signup && (password.length < 12 || typeof name !== "string" || !name.trim() || name.trim().length > 80))) {
      res.status(400).json({error:"Check your email and password. New accounts need a name and at least 12 password characters."}); return;
    }
    const windowMs = 15 * 60 * 1000;
    const windowStart = Math.floor(Date.now()/windowMs)*windowMs;
    const limit = await getDB().collection<{_id:string; count:number; expires:Date}>("loginLimits").findOneAndUpdate(
      {_id:digest(String(req.ip) + ":" + windowStart)}, {$inc:{count:1}, $setOnInsert:{expires:new Date(windowStart+windowMs)}},
      {upsert:true,returnDocument:"after"});
    if (limit && limit.count > 50) { res.status(429).json({error:"Too many attempts. Try again in 15 minutes."}); return; }
    const address = email.trim().toLowerCase();
    let account = await accounts().findOne({email:address});
    const salt = signup ? randomBytes(16).toString("hex") : account?.salt ?? "unregistered-account";
    const key = await derive(password,salt,64) as Buffer;
    if (signup) {
      const record = {name:name.trim(),email:address,salt,hash:key.toString("hex")};
      const inserted = await accounts().insertOne(record);
      account = {...record,_id:inserted.insertedId};
    } else if (!account?.hash || !timingSafeEqual(key, Buffer.from(account.hash,"hex"))) {
      res.status(401).json({error:"The email or password is incorrect."}); return;
    }
    await startSession(res, account._id);
    res.status(signup ? 201 : 200).json({data:{id:account._id.toString(),name:account.name,email:account.email}});
  } catch(error) {
    if (error instanceof MongoServerError && error.code === 11000) { res.status(409).json({error:"An account already uses this email. Try signing in."}); return; }
    next(error);
  }
};
authRouter.post("/signup",authenticate);
authRouter.post("/signin",authenticate);

async function startSession(res: Response, owner: ObjectId) {
  const token = randomBytes(32).toString("hex");
  await sessions().insertOne({owner, digest:digest(token), expires:new Date(Date.now()+duration)});
  res.cookie(cookie, token, {...cookieOptions(), maxAge:duration});
}

const google = new OAuth2Client();
const nonceCookie = "agentcut_google_nonce";
authRouter.get("/google/config", (req,res) => {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  if (!clientId) { res.json({clientId:null}); return; }
  const existing = /(?:^|;\s*)agentcut_google_nonce=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? "");
  const nonce = existing?.[1] ?? randomBytes(32).toString("hex");
  res.cookie(nonceCookie, nonce, {...cookieOptions(),maxAge:60*60*1000}).json({clientId,nonce});
});

authRouter.post("/google", async (req,res,next) => {
  const audience = process.env.GOOGLE_OAUTH_CLIENT_ID;
  if (!audience) { res.status(503).json({error:"Google sign-in is unavailable. Continue with email."}); return; }
  const nonce = /(?:^|;\s*)agentcut_google_nonce=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? "")?.[1];
  if (!req.is("application/json") || !nonce || typeof req.body?.credential !== "string") {
    res.status(400).json({error:"Refresh the page and try Google again."}); return;
  }
  let identity;
  try {
    const ticket = await google.verifyIdToken({idToken:req.body.credential, audience});
    identity = ticket.getPayload();
  } catch {
    res.status(401).json({error:"Google could not verify this sign-in. Please try again."}); return;
  }
  if (!identity?.sub || identity.nonce !== nonce || !identity.email_verified || !identity.email) {
    res.status(401).json({error:"A verified Google account is required."}); return;
  }
  try {
    const account = await accounts().findOneAndUpdate(
      {googleSubject:identity.sub},
      {$setOnInsert:{name:identity.name || identity.email,email:identity.email.trim().toLowerCase()}},
      {upsert:true,returnDocument:"after"}
    );
    if (!account) throw new Error("Google account creation failed.");
    await startSession(res,account._id);
    res.clearCookie(nonceCookie,cookieOptions()).sendStatus(204);
  } catch(error) {
    if (error instanceof MongoServerError && error.code === 11000) {
      res.status(409).json({error:"This email already has a studio. Sign in using its original method."}); return;
    }
    next(error);
  }
});
