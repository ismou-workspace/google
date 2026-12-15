import { AppAccountMenu, useAppSession, useLauncherApps } from '@ismou-workspace/app-react';
import { AppFrame, GoogleAppIcon, SidebarNav, SidebarNavItem } from '@ismou-workspace/ui';
import { GearSixIcon, LinkIcon } from '@phosphor-icons/react';
import { Link, Outlet, useLocation, useMatch, useNavigationType } from 'react-router';
import { GOOGLE_WEB_PATHS } from '../app.paths';
import { useMessages } from '../translations';

/** The bridge's frame: the account's link to Google, and the settings for administrators. */
export function GoogleLayout() {
  const t = useMessages().layout;
  const { administrator } = useAppSession();
  const apps = useLauncherApps();
  const inSettings = useMatch(GOOGLE_WEB_PATHS.settings) !== null;
  // A page entered by a link comes from the right, one reached by the history's back from the left.
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  return (
    <AppFrame
      appIcon={<GoogleAppIcon />}
      appName={t.appName}
      brandLink={<Link to={GOOGLE_WEB_PATHS.home} />}
      navigation={
        <SidebarNav label={t.navigation}>
          <SidebarNavItem asChild active={!inSettings} icon={<LinkIcon />}>
            <Link to={GOOGLE_WEB_PATHS.home}>{t.connection}</Link>
          </SidebarNavItem>
        </SidebarNav>
      }
      sidebarFooter={
        administrator && (
          <SidebarNav label={t.navigation}>
            <SidebarNavItem asChild active={inSettings} icon={<GearSixIcon />}>
              <Link to={GOOGLE_WEB_PATHS.settings}>{t.settings}</Link>
            </SidebarNavItem>
          </SidebarNav>
        )
      }
      apps={apps}
      account={<AppAccountMenu />}
      pageKey={pathname}
      pageDirection={navigationType === 'POP' ? 'back' : 'forward'}
    >
      <Outlet />
    </AppFrame>
  );
}
