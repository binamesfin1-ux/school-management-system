import { createContext, useContext } from 'react';

// Which specialist workspace the current screen belongs to: 'academics' or
// 'registrar', and null everywhere else (the director's /admin tree, student
// pages, ...). The specialist layouts provide it around their <Outlet />, so a
// director stepping in for oversight can be scoped to that role's view instead
// of seeing director-only actions the role itself is never offered.
const WorkspaceScopeContext = createContext(null);

export function WorkspaceScopeProvider({ value, children }) {
  return <WorkspaceScopeContext.Provider value={value}>{children}</WorkspaceScopeContext.Provider>;
}

export function useWorkspaceScope() {
  return useContext(WorkspaceScopeContext);
}
