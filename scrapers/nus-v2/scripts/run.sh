#!/bin/bash
set -e

# Print date for logs
date

# Ensure cwd is the root of the v2 scraper project
cd "$(dirname "$0")"
cd ..

# Print to Node version for logs
echo "Running on Node version: $(node --version)"

# Build the scraper
rm -rf build
pnpm build

# Run the scraper
echo "Running scraper"
node build/index.js all

# Update docs
pnpm docs

# Scan all CourseReg rounds, including revisions to earlier reports. CourseReg
# rounds follow regular-semester registration, so the scheduled refresh runs
# only when the shared scraper config points at semester 1 or 2.
coursereg_dir=../demand-allocation-scraper
course_reg_semester=$(node -p "require('nusmods-academic-calendar').scraperPeriod.semester" 2>/dev/null || echo "")
if [ "$course_reg_semester" != "1" ] && [ "$course_reg_semester" != "2" ]; then
  echo "Skipping CourseReg refresh: configured semester '${course_reg_semester:-unknown}' is outside the CourseReg season (semesters 1 and 2)." >&2
elif [ -x "$coursereg_dir/.venv/bin/python" ]; then
  echo "Checking CourseReg reports"
  if ! (cd "$coursereg_dir" && pnpm dev all); then
    echo "CourseReg refresh failed. The main NUS data refresh succeeded." >&2
  fi
else
  echo "Skipping CourseReg refresh. Set up the demand allocation scraper's .venv to enable it." >&2
fi

# Syncing with live data is done via symlink, no need to copy or rsync

# pm2 doesn't restart processes that have stopped, so this just noops until
# the next cron restart
echo "Finished syncing data. Sleeping."
