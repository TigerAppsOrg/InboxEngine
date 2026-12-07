/** Remove session-bearing LISTSERV query parameters before storage or provider calls. */
export function stripListservSessions(text: string): string {
  return text.replace(/(?:https?:\/\/lists\.princeton\.edu)?\/cgi-bin\/wa\?[^\s"'<>]+/gi, raw => {
    try {
      const url = new URL(raw.replace(/&amp;/g, '&'), 'https://lists.princeton.edu');
      const attachment = [...url.searchParams.keys()].some(k => k.toUpperCase() === 'A3');
      const allowed = attachment ? ['A3', 'L', 'P', 'T', 'N'] : ['A2', 'L'];
      url.search = new URLSearchParams([...url.searchParams].filter(([k]) => allowed.includes(k.toUpperCase()))).toString();
      url.hash = '';
      return url.toString();
    } catch { return ''; }
  });
}
