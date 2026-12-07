import { AppAccountMenu, useAppSession, useLauncherApps } from '@ismou-workspace/app-react';
import { AppFrame, GoogleAppIcon, SidebarNav, SidebarNavItem } from '@ismou-workspace/ui';
import { GearSixIcon, LinkIcon } from '@phosphor-icons/react';
import { Link, Outlet, useMatch } from 'react-router';
import { GOOGLE_WEB_PATHS } from '../app.paths';
import { useMessages } from '../translations';

/** The bridge's frame: the account's link to Google, and the settings for administrators. */
export function GoogleLayout() {
  const t = useMessages().layout;
  const { administrator } = useAppSession();
  const apps = useLauncherApps();
  const inSettings = useMatch(GOOGLE_WEB_PATHS.settings) !== null;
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
          {administrator && (
            <SidebarNavItem asChild active={inSettings} icon={<GearSixIcon />}>
              <Link to={GOOGLE_WEB_PATHS.settings}>{t.settings}</Link>
            </SidebarNavItem>
          )}
        </SidebarNav>
      }
      apps={apps}
      account={<AppAccountMenu />}
    >
      <Outlet />
    </AppFrame>
  );
}
