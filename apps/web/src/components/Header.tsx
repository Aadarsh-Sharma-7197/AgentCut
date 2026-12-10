import React from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { ChevronDown, LogOut } from "lucide-react";
import { Button } from "./ui/controls";

interface HeaderProps {
  name: string;
  onHomeClick: () => void;
}

export const Header: React.FC<HeaderProps> = ({ onHomeClick, name }) => {
  const [error,setError] = React.useState(false);
  async function logout() {
    try {
      const result = await fetch("/api/auth/signout", {method:"POST"});
      if (!result.ok) throw new Error();
      window.location.replace("/");
    } catch { setError(true); }
  }
  return (
    <header className="app-header">
      <div className="header-content">
        <button className="brand-wrapper" aria-label="AgentCut studio projects" onClick={onHomeClick}>
          <span className="ac-mark" aria-hidden="true"><i /><i /><i /></span>
          <span className="brand-title">AgentCut</span>
          <span className="studio-context">Studio</span>
        </button>
        <div className="studio-account"><Menu.Root><Menu.Trigger asChild><Button variant="ghost" size="sm" aria-label={"Account menu for "+name}>
          <span className="profile-initial" aria-hidden="true">{Array.from(name.trim())[0]?.toUpperCase()}</span><span className="studio-home">{name}</span><ChevronDown size={13}/>
        </Button></Menu.Trigger><Menu.Portal><Menu.Content className="ui-menu" align="end" sideOffset={6}>
          <Menu.Item onSelect={()=>void logout()}><LogOut size={15}/>Sign out</Menu.Item>
        </Menu.Content></Menu.Portal></Menu.Root>{error && <span role="alert">Sign out failed. Try again.</span>}</div>
      </div>
    </header>
  );
};

