import { ArrowUpRight, Eye, EyeOff, ArrowRight } from "lucide-react";
import { Button, Input } from "./ui/controls";
import { useEffect, useState, type FormEvent } from "react";
import "./account.css";
import { GoogleSignIn } from "./GoogleSignIn";

export interface Account { id: string; name: string; email: string }
export function studioDestination() {
  const project = new URLSearchParams(window.location.hash.slice(1)).get("project");
  return "/studio" + (project && /^[0-9a-f]{24}$/i.test(project) ? "#project=" + project : "");
}
export function AccountPage({ signup }: { signup: boolean }) {
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { document.title = (signup ? "Create your account" : "Sign in") + " · AgentCut"; }, [signup]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    const body = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const response = await fetch("/api/auth/" + (signup ? "signup" : "signin"), {
        method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(body)
      });
      if (!response.ok) throw new Error((await response.json()).error || "Please try again.");
      window.location.replace(studioDestination());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not connect to your studio.");
      setPending(false);
    }
  }
  return <main className="ac-account">
      <aside className="account-art">
        <header><a href="/" className="account-brand" aria-label="AgentCut home"><span className="ac-mark" aria-hidden="true"><i/><i/><i/></span>AgentCut</a><a href="/" className="account-home">Back to website <ArrowUpRight size={14}/></a></header>
        <p>Your footage.<br/>Your final cut.</p>
      </aside>
    <section className="account-panel" aria-labelledby="account-title">
      <div className="account-form-wrap">
        <h1 id="account-title">{signup ? "Create an account" : "Sign in"}</h1>
        <p className="account-switch">{signup ? "Already have an account?" : "New to AgentCut?"} <a href={(signup ? "/signin" : "/signup") + location.hash}>{signup ? "Sign in" : "Create an account"}</a></p>
        <form onSubmit={submit}>
          {signup && <label>Your name<Input required maxLength={80} autoComplete="name" name="name" /></label>}
          <label>Email address<Input required type="email" name="email" maxLength={254} autoComplete="email" /></label>
          <div className="account-password-field"><label htmlFor="account-password">Password</label><span className="account-password"><Input id="account-password" required type={visible ? "text" : "password"} name="password" minLength={signup ? 12 : 1} maxLength={256} autoComplete={signup ? "new-password" : "current-password"} aria-describedby={signup ? "password-hint" : undefined}/><button type="button" aria-label={visible ? "Hide password" : "Show password"} onClick={()=>setVisible(!visible)}>{visible ? <EyeOff size={16}/> : <Eye size={16}/>}</button></span></div>
          {signup && <small id="password-hint">Use at least 12 characters.</small>}
          {error && <p className="account-error" role="alert">{error}</p>}
          <Button type="submit" className="account-submit" disabled={pending}>{pending ? "Opening your studio…" : signup ? "Create account" : "Sign in"} <ArrowRight size={16}/></Button>
        </form>
        <GoogleSignIn destination={studioDestination()} />
      </div>
    </section>
  </main>;
}
