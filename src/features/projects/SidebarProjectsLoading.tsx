// What holds the sidebar's Projects while they load: the same rows as last
// time, so nothing below them moves when they come.
import { Project } from '@droidex/icons';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { isEmbedded } from '../../lib/embed';
import { SidebarSectionHeading } from '../../components/SidebarSectionHeading';
import { Row } from '../../components/ui/Row';
import { lastSidebarProjectRows } from './client';

const icon = <Project className="size-icon-md" />;

/** With none last time, what comes is the row that starts one. */
export function SidebarNewProjectLoading() {
  if (isEmbedded() || lastSidebarProjectRows() > 0) return null;
  return <Row aria-hidden icon={icon} label="" />;
}

export function SidebarProjectsLoading() {
  const dispatch = useStoreDispatch();
  const open = useStoreSelector((state) => !state.sidebarProjectsCollapsed);
  const rows = lastSidebarProjectRows();
  if (isEmbedded() || rows === 0) return null;
  return (
    <>
      <SidebarSectionHeading
        label="Projects"
        open={open}
        onToggle={() => {
          dispatch({ type: 'TOGGLE_SIDEBAR_PROJECTS' });
        }}
        action={<span className="-m-1.5 size-control-sm shrink-0" />}
      />
      {open &&
        Array.from({ length: rows }, (_, index) => (
          <Row
            key={index}
            aria-hidden
            icon={icon}
            label={<span className="skeleton-block inline-block h-3 w-28" />}
          />
        ))}
    </>
  );
}

/** Chromium keeps a failed import, so trying again reloads the window. */
export function SidebarProjectsFailed() {
  return (
    <Row
      icon={icon}
      label="Projects didn’t load"
      meta="Retry"
      onClick={() => {
        window.location.reload();
      }}
    />
  );
}
