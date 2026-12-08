import { useEffect, useRef, useState } from "react";


interface GoogleIdentity {
  initialize(config: { client_id: string; nonce: string; callback: (result: { credential: string }) => void }): void;
  renderButton(host: HTMLElement, options: Record<string, string | number>): void;
}
declare global { interface Window { google?: { accounts?: { id?: GoogleIdentity } } } }

async function loadIdentity() {
  const response = await fetch("/api/auth/google/config");
  if (!response.ok) throw new Error();
  const config = await response.json();
  if (!config.clientId) return null;
  await new Promise<void>((resolve, reject) => {
    if (window.google?.accounts?.id) { resolve(); return; }
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error());
    document.head.appendChild(script);
  });
  return {config, id:window.google?.accounts?.id};
}
let initialization: ReturnType<typeof loadIdentity> | undefined;

export function GoogleSignIn({destination}: {destination:string}) {
  const host = useRef<HTMLDivElement>(null);
  const [status,setStatus] = useState<"loading"|"ready"|"unavailable">("loading");
  const [error,setError] = useState("");
  useEffect(() => {
    let active = true;
    initialization ??= loadIdentity();
    initialization.then(result => {
      if (!active || !host.current) return;
      if (!result?.id) { setStatus("unavailable"); return; }
      result.id.initialize({
        client_id:result.config.clientId, nonce:result.config.nonce,
        callback:async ({credential}) => {
          try {
            const response = await fetch("/api/auth/google",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({credential})});
            if (!response.ok) throw new Error((await response.json()).error);
            location.replace(destination);
          } catch(cause) { setError(cause instanceof Error ? cause.message : "Google sign-in failed. Please try again."); }
        }
      });
      result.id.renderButton(host.current,{theme:"filled_black",size:"large",text:"continue_with",width:Math.floor(host.current.clientWidth)});
      setStatus("ready");
    }).catch(()=>{ if(active) setStatus("unavailable"); });
    return ()=>{active=false;};
  },[destination]);
  return <div className="account-google">
    <div className="account-divider"><span>or</span></div>
    <div ref={host} />
    {status!=="ready" && <button type="button" disabled>Continue with Google</button>}
    {status==="unavailable" && <p className="account-provider-note">Google sign-in is unavailable. Continue with email.</p>}
    {error && <p role="alert" className="account-error">{error}</p>}
  </div>;
}
