/**
 * The licence text (scripts/licences.mjs writes it) as what a screen shows: headings and paragraphs.
 * Licence texts are wrapped by hand for a wide page, so on a narrow one their lines are joined again.
 * The page of the app and the one of AuthDeck Agent both read it with this.
 */
export interface Paragraph {
  heading: boolean;
  text: string;
}

const SEPARATOR = /^~{70}$/m;
/** A line that was wrapped by hand is about as long as the page it was written for. */
const WRAPPED = 50;
/** What begins on a line of its own, however long the line before it is. */
const BEGINS_ANEW = /^(?:[-*•]\s|\(?(?:\d{1,2}|[a-z]|[ivx]{1,4})[.)]\s|Copyright\b|©|https?:\/\/)/i;

function joined(paragraph: string): string {
  let text = '';
  let before = 0;
  for (const raw of paragraph.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (!text) text = line;
    else text += before >= WRAPPED && !BEGINS_ANEW.test(line) ? ` ${line}` : `\n${line}`;
    before = line.length;
  }
  return text;
}

export function licenceParagraphs(text: string): Paragraph[] {
  return text.replace(/\r\n/g, '\n').split(SEPARATOR).flatMap((part, at) => {
    const [head = '', ...rest] = part.trim().split(/\n\s*\n/);
    // The first part is the introduction: the page has its title already.
    if (at === 0) return rest.map((paragraph) => ({ heading: false, text: joined(paragraph) }));
    // The list of what is included has one part to a line.
    const list = head === 'What is included';
    return [{ heading: true, text: head }, ...rest.map((paragraph) => ({ heading: false, text: list ? paragraph : joined(paragraph) }))];
  }).filter((paragraph) => paragraph.text !== '');
}
