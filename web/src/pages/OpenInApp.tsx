import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { useSession } from '../lib/session';
import { AuthBrand } from './auth/SignIn';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The address of a link to send someone: it opens the project in their desktop app. */
export function appLink(projectId: string): string {
  return `multiparity://open?server=${encodeURIComponent(window.location.origin)}&project=${encodeURIComponent(projectId)}`;
}

/**
 * /open/p/:projectId, the page a shared link lands on. It hands the project to the desktop app
 * straight away, and offers the web and the app's download for anyone without it. No sign-in
 * needed: the app checks access with the person's own account.
 */
export default function OpenInApp() {
  const { projectId = '' } = useParams();
  const { me } = useSession();
  const [name, setName] = useState<string | null>(null);
  const valid = UUID.test(projectId);
  const link = valid ? appLink(projectId) : '';

  useEffect(() => {
    if (!me || !valid) return;
    api.project(projectId).then((p) => setName(p.name), () => setName(null));
  }, [me, projectId, valid]);

  // Try the app once. If it is not installed, nothing happens and the page stays.
  useEffect(() => {
    if (link) window.location.href = link;
  }, [link]);

  return (
    <div className="auth">
      <AuthBrand />
      <div className="form">
        <div className="panel openapp">
          {!valid ? (
            <>
              <h2>That link isn't complete</h2>
              <p>It should end in a project's id. Ask whoever sent it for the link again.</p>
              <p className="fine"><Link to="/">Go to your projects</Link></p>
            </>
          ) : (
            <>
              <h2>{name ? `Opening ${name}` : 'Opening the project'} in MultiParity</h2>
              <p>
                Your browser may ask to open the MultiParity app. Allow it, and the project opens there: in your folder if you sync it
                already, or ready to sync to your computer.
              </p>
              <a className="btn pri" href={link}>Open in the app</a>
              <p className="fine">
                Nothing happened? <Link to="/get-app">Get the desktop app</Link>, or <Link to={`/p/${projectId}/today`}>open the project on the web</Link> instead.
                You need to be given access to the project to see it either way.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
