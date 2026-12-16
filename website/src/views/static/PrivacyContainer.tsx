import React from 'react';

import config from 'config';

import ExternalLink from 'views/components/ExternalLink';
import StaticPage from './StaticPage';

const PrivacyContainer: React.FC = () => (
  <StaticPage title="Privacy Policy">
    <h2>Privacy Policy</h2>
    <p>
      <em>Last updated: December 15, 2026</em>
    </p>

    <h3>Overview</h3>
    <p>
      NUSMods is a free timetable builder for NUS students. This page explains, in plain language,
      what data the app handles. The short version: NUSMods does not require an account and does not
      run a database of user data. Your work stays in your browser — the exceptions are features you
      trigger yourself: sharing or exporting your timetable, running the optimiser, reporting a
      course error or correcting a venue record, and an optional Google Drive sync.
    </p>

    <h3>What we don&apos;t collect</h3>
    <ul>
      <li>
        <strong>No account needed.</strong> You can use NUSMods without signing up or signing in.
      </li>
      <li>
        <strong>No personal details for normal use.</strong> The one exception is the optional
        course error report form, which asks for your name, school email, and matriculation number
        so the relevant faculty can follow up (described below).
      </li>
      <li>
        <strong>No database of user data.</strong> There are no accounts or profiles. Your
        timetables and planner live in your browser. Some features send data when you use them, as
        described below. Analytics also sends usage information automatically unless you opt out.
        Cloud saves go to your own Google Drive, never to our servers.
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
      <li>
        Contact details from the course error report form (name, school email, matriculation
        number), saved so the form can be pre-filled next time
      </li>
      <li>Cached copies of module and venue data, so the app loads quickly</li>
    </ul>
    <p>
      This data stays on your device. Clearing your browser&apos;s site data for nusmods.com will
      delete it.
    </p>

    <h3>When your data leaves your browser</h3>
    <p>These features are optional and only send data when you use them:</p>
    <ul>
      <li>
        <strong>Shortening a share link</strong> sends the share URL to NUSMods&apos; link
        shortening service, which stores it so the short link can redirect visitors. The URL only
        encodes module codes and selected lessons — not lesson titles, venues, or times.
      </li>
      <li>
        <strong>Exporting an image or PDF</strong> sends your timetable (modules, lessons, colors,
        and display settings) to NUSMods&apos; export service, which renders the file and sends it
        back without storing it.
      </li>
      <li>
        <strong>Running the optimiser</strong> sends your chosen modules, pinned lessons, free days
        and time preferences to the NUSMods optimiser service, which computes a timetable
        arrangement from them and sends it back.
      </li>
      <li>
        <strong>Reporting a course error</strong> sends the form — your name, school email,
        matriculation number, faculty, and message — to a NUSMods service that emails the relevant
        faculty or department and CCs you.
      </li>
      <li>
        <strong>Improving a venue record</strong> sends your correction — the venue, room, floor and
        map position, plus your email address if you choose to provide one — to NUSMods&apos; venue
        feedback service.
      </li>
      <li>
        <strong>Google Drive sync</strong> saves data to your own Google Drive (see the next
        section). It never goes to NUSMods.
      </li>
    </ul>

    <h3>Optional Google Drive sync</h3>
    <p>
      NUSMods is rolling out an optional Google Drive sync feature. It is off by default, and the
      feature is completely hidden unless the NUSMods team has enabled it. If it is available to
      you, you will see a Google Drive section on the timetable and planner pages, with three
      buttons:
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
        itself. A report may also include app state — for example your timetables and planner — and,
        if a course error report fails to send, the contents of that form. This helps us fix bugs.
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
