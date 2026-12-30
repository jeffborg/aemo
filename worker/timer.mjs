// Starts the daily data job on GitHub, whose own schedule can run hours late or not at all.
const JOB = 'https://api.github.com/repos/jeffborg/aemo/actions/workflows/daily.yml/dispatches';

export default {
  // Cloudflare serves the files in web/ itself. Only addresses with no file get here.
  fetch: (request, env) => env.ASSETS.fetch(request),

  async scheduled(controller, env) {
    if (!env.GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is not set');
    const response = await fetch(JOB, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        'User-Agent': 'aemo-daily-timer', // GitHub refuses requests without one
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ ref: 'main' }),
    });
    // Throwing marks the run as failed in Cloudflare
    if (!response.ok) throw new Error(`GitHub answered ${response.status}: ${await response.text()}`);
  },
};
