import React from "react";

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
        <div className="studio-account"><span className="studio-home">{name}</span><button className="studio-signout" onClick={logout}>Sign out</button>{error && <span role="alert">Sign out failed. Try again.</span>}</div>
      </div>
    </header>
  );
};

