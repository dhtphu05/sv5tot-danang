import { useEffect, useState } from 'react';
import { getPathForStaffRoute, parseStaffUrlPath } from '../../staff/permissions';

export function useProgramReviewSelection(route: 'collective_review' | 'white_bird_review', defaultId = '') {
  const [selectedId, setSelectedId] = useState(() => {
    if (typeof window === 'undefined') return defaultId;
    const target = parseStaffUrlPath(window.location.pathname);
    return target.routeId === route && target.applicationId ? target.applicationId : defaultId;
  });
  const [workspaceOpen, setWorkspaceOpen] = useState(Boolean(selectedId));

  // Keep reload on the current dossier after a quick switch or a return to the list.
  useEffect(() => {
    const target = parseStaffUrlPath(window.location.pathname);
    if (target.routeId !== route || !target.applicationId) return;
    const path = getPathForStaffRoute(route, workspaceOpen ? selectedId : undefined);
    if (window.location.pathname !== path) window.history.replaceState(window.history.state, '', path);
  }, [route, selectedId, workspaceOpen]);

  return { selectedId, setSelectedId, workspaceOpen, setWorkspaceOpen };
}
