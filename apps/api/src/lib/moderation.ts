/** Moderators are configured by email (MODERATOR_EMAILS, comma-separated). Everyone else gets 404s. */
export function isModerator(email: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.MODERATOR_EMAILS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .includes(email.toLowerCase());
}
