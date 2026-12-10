import { ArrowUpRight, Play, Menu, X } from "lucide-react";
import { Button } from "./ui/controls";
import { useState } from "react";
import { FilmRibbon } from "./FilmRibbon";
import { CutDemo } from "./CutDemo";
import { FeatureShowcase } from "./FeatureShowcase";
import "./landing.css";

function Wordmark() {
  return <a className="ac-wordmark" aria-label="AgentCut home" href="/"><span className="ac-mark" aria-hidden="true"><i /><i /><i /></span>AgentCut</a>;
}

export function LandingPage({signedIn}: {signedIn: boolean}) {
  const [menu,setMenu] = useState(false);
  const destination = signedIn ? "/studio" : "/signup";
  return (
    <div className="ac-landing">
      <a className="ac-skip" href="#content">Skip to content</a>
      <div className="ac-shell">
        <header className="ac-nav">
          <Wordmark />
          <button className="ac-menu" aria-expanded={menu} aria-controls="landing-navigation" onClick={()=>setMenu(!menu)} aria-label={menu ? "Close navigation" : "Open navigation"}>{menu ? <X size={20}/> : <Menu size={20}/>}</button>
          <nav id="landing-navigation" aria-label="Main navigation" data-open={menu} onClick={()=>setMenu(false)} onKeyDown={event=>{if(event.key==="Escape"){setMenu(false);document.querySelector<HTMLButtonElement>(".ac-menu")?.focus();}}}>
            <a href="#features">Features</a><a href="#demo">Editing demo</a><a href="#workflow">Workflow</a>
            {!signedIn && <a href="/signin">Sign in</a>}
            <Button asChild size="sm"><a href={destination}>{signedIn ? "Open studio" : "Create account"} <ArrowUpRight size={16}/></a></Button>
          </nav>
        </header>
        <main id="content">
          <section className="ac-stage" aria-labelledby="ac-title">
            <div className="ac-art" aria-hidden="true"><FilmRibbon /></div>
            <div className="ac-copy">
              <h1 id="ac-title">Find your<br /><span>first cut.</span></h1>
              <p>Give your footage a direction. AgentCut turns plain-English editing requests into changes you can review on your timeline.</p>
              <div className="ac-actions">
                <Button asChild><a href={destination}>{signedIn ? "Open studio" : "Start editing"} <ArrowUpRight size={16}/></a></Button>
                <Button asChild variant="outline"><a href="#demo"><Play size={15}/>Try the demo</a></Button>
              </div>
            </div>
          </section>
          <FeatureShowcase />
          <CutDemo />
          <section className="ac-workflow" id="workflow" aria-labelledby="ac-workflow-title">
            <h2 id="ac-workflow-title">Inside the<br/>editing studio.</h2>
            <dl>
              <div><dt>Bring your footage.</dt><dd>Upload a recording to your project. Search its transcript, scenes and quiet moments as you decide what belongs in the cut.</dd></div>
              <div><dt>Direct the edit.</dt><dd>Ask the agent to trim or split a clip. Review the plan, apply it, then adjust the timing yourself.</dd></div>
              <div><dt>Finish the sequence.</dt><dd>Add a slow push-in, dip to black or include captions. Export the sequence as an MP4 while you work.</dd></div>
            </dl>
          </section>
          <section className="ac-invite"><div><h2>Make your first cut.</h2><p>Bring a recording. Give it one editing instruction.</p></div><Button asChild><a href={destination}>{signedIn ? "Open studio" : "Create your studio"} <ArrowUpRight size={16}/></a></Button></section>
        </main>
        <footer className="ac-footer"><div><Wordmark/><p>AI-assisted video editing.</p></div>
          <nav aria-label="Product"><strong>Product</strong><a href="#features">Features</a><a href="#demo">Interactive demo</a><a href="#workflow">Workflow</a></nav>
          <nav aria-label="Studio"><strong>Studio</strong><a href="/studio">Your projects</a>{!signedIn && <><a href="/signin">Sign in</a><a href="/signup">Create account</a></>}</nav>
        </footer>
      </div>
    </div>
  );
}
