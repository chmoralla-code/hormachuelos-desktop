/**
 * Whether a message asks for a picture or a clip to be made: a making word
 * ("generate", "draw", "make") with a picture word, or a bare "draw ...".
 * A miss is fine - the reply turns quiet as soon as the generate tool starts.
 */
export function pictureAsk(text: string, after?: "image" | "video" | null): "image" | "video" | null {
  const words = text.toLowerCase();
  // "How do I make a portrait photo?" asks how, not for a picture; "regenerate
  // your answer" wants the text again.
  if (/^\s*(how|why|what|where|when|which|who)\b/.test(words)) return null;
  if (/\b(regenerate|regen\w*|redo)\s+(your|the|that|this|my)?\s*(last\s+)?(answer|response|reply|message|text|summary)\b/.test(words)) return null;
  const making = /\b(generate|regenerate|regen\w*|regerate|redo|remake|recolou?r|create|make|draw|paint|produce|illustrate|gawa|gawin)\b/.test(words) || /^\s*(draw|paint|sketch)\b/.test(words);
  // Work on a project ("make the logo bigger on the page") is not a picture to make.
  const project = /\b(component|website|site|page|css|html|code|function|app|file|folder|button|player|editor|script|project|repo)\b/.test(words);
  // Right after a picture, "change the color to gold" or "remove the hat" works on it too.
  const tweak = Boolean(after) && /\b(change|edit|turn|modify|recolou?r|replace|swap|remove|add)\b/.test(words);
  if ((!making && !tweak) || project) return null;
  if (/\b(video|clip|animation)\b/.test(words)) return "video";
  // "make it blue", "again but brighter" right after a picture: more of the same.
  // "now create a caption for it" or "add tests" after a picture is writing, not a picture.
  const writing = /\b(caption|captions|text|tests?|email|essay|summary|answer|list|table|plan|poem|post|article|translation)\b/.test(words);
  if (after && words.length <= 160 && !/\b(image|images|picture|pictures|photo|photos|pic|pics)\b/.test(words)) return writing ? null : after;
  if (/\b(image|images|picture|pictures|photo|photos|pic|pics|illustration|drawing|portrait|wallpaper|artwork|meme|sticker|face)\b/.test(words)) return "image";
  if (/^\s*(draw|paint|sketch)\b/.test(words)) return "image";
  // "regenerate it but make the fire blue": a picture, though none is named.
  return words.length <= 100 && /\b(regenerate|regerate)\b/.test(words) ? "image" : null;
}
