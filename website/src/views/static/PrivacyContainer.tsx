import React from 'react';

import config from 'config';

import ExternalLink from 'views/components/ExternalLink';
import StaticPage from './StaticPage';

const PrivacyContainer: React.FC = () => (
  <StaticPage title="Privacy Policy">
    <h2>Privacy Policy</h2>
    <p>
      <em>Last updated: December 14, 2026</em>
    </p>

    <h3>Overview</h3>
    <p>
      NUSMods is a free timetable builder for NUS students. This page explains, in plain language,
      what data the app handles. The short version: NUSMods does not require an account, does not
      store your data on our servers, and everything you create stays in your browser — unless you
      choose to sync it to your own Google Drive.
    </p>

    <h3>What we don&apos;t collect</h3>
    <ul>
      <li>
        <strong>No account needed.</strong> You can use NUSMods without signing up or signing in.
      </li>
      <li>We don&apos;t ask for your name, email address, or student ID.</li>
      <li>
        We don&apos;t store your timetables, planner, or settings on our servers. There is no
        database of user data.
      </li>
      <li>
        We don&apos;t sell your data. NUSMods itself doesn&apos;t show ads — the third-party Disqus
        comments widget may show its own.
      </li>
    </ul>

    <h3>What&apos;s stored on your device</h3>
    <p>NUSMods saves your work in your browser&apos;s local storage. This includes:</p>
    <ul>
      <li>Your timetables — the lessons you have added, your colors, and hidden modules</li>
      <li>Your course planner</li>
      <li>Your theme and color scheme</li>
      <li>Your settings, including your choice on whether to allow analytics</li>
      <li>Cached copies of module and venue data, so the app loads quickly</li>
    </ul>
    <p>
      This data stays on your device. Clearing your browser&apos;s site data for nusmods.com will
      delete it.
    </p>

    <h3>Optional Google Drive sync</h3>
    <p>
      NUSMods has an optional Google Drive sync feature. It is off by default, and the feature is
      completely hidden unless the NUSMods team has enabled it. If it is available to you, you will
      see a Google Drive section on the timetable and planner pages, with three buttons:
    </p>
    <ul>
      <li>
        <strong>Save to Drive</strong> — saves your timetables or planner as a small JSON file
        (nusmods-timetables.json or nusmods-planner.json)
      </li>
      <li>
        <strong>Load from Drive</strong> — restores a copy you saved earlier
      </li>
      <li>
        <strong>Delete cloud copy</strong> — permanently deletes the file from your Drive
      </li>
    </ul>
    <p>What this means for your privacy:</p>
    <ul>
      <li>
        The file is saved in a hidden app-data folder in your own Google Drive. It does not appear
        in your Drive file list, and only NUSMods can open it.
      </li>
      <li>
        The file goes directly from your browser to Google. NUSMods&apos; servers never see or store
        it.
      </li>
      <li>
        You are asked to sign in with Google and grant permission each time you save or load.
        NUSMods only asks for permission to access its own app data in your Drive (the{' '}
        <code>drive.appdata</code> permission). It cannot read, change, or delete anything else in
        your Drive.
      </li>
      <li>
        Sign-in uses Google Identity Services and hands NUSMods a short-lived access token that
        expires after that one action. We do not store tokens.
      </li>
      <li>
        To revoke access, delete your cloud copy from within the app, or remove NUSMods&apos; access
        from your Google account&apos;s security settings.
      </li>
    </ul>

    <h3>Third-party services</h3>
    <ul>
      <li>
        <strong>Analytics:</strong> we use Matomo, open-source analytics software that we host
        ourselves at analytics.nusmods.com. It collects anonymous, aggregated usage information —
        pages visited, browser and device type — so we know which features people use. We do not use
        it for advertising or share it with anyone. You can opt out in Settings.
      </li>
      <li>
        <strong>Error reporting:</strong> when the app breaks, Sentry (sentry.io) may receive a
        report containing technical details such as your browser, operating system, and the error
        itself. This helps us fix bugs.
      </li>
      <li>
        <strong>Comments:</strong> module pages show comments powered by Disqus, a third-party
        service with its own privacy policy. Disqus may show its own ads and load its own tracking
        code. In Settings, you can choose to load comments only when you want to read them.
      </li>
    </ul>

    <h3>Cookies</h3>
    <p>
      NUSMods itself does not set cookies. Matomo sets a cookie on analytics.nusmods.com to count
      visits and to remember if you have opted out of tracking. Disqus may set its own cookies when
      comments load.
    </p>

    <h3>Contact</h3>
    <p>
      Questions? Email us at <a href={`mailto:${config.contact.email}`}>{config.contact.email}</a>{' '}
      or open an issue on <ExternalLink href={config.contact.githubRepo}>GitHub</ExternalLink>.
    </p>
  </StaticPage>
);

export default PrivacyContainer;
