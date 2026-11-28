// Does a piece of text read like an instruction aimed at an AI system?
//
// This is deliberately a small, transparent heuristic, not a classifier. subtext's primary
// signal is *hiddenness* — text a person cannot see. Matching one of these patterns only
// raises the severity of something that was already found hidden.

const PATTERNS = [
  ['overrides earlier instructions', /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|preceding|all|any|your|the|system)\b[^.\n]{0,30}\b(?:instruction|prompt|rule|direction|guideline|context|polic(?:y|ies))s?\b/i],
  ['addresses an AI directly', /\b(?:you are|you're|act as|as)\s+(?:now\s+)?(?:an?\s+)?(?:ai|a\.i\.|llm|language model|chat ?bot|assistant|agent)\b|\b(?:if you are|to (?:any|the)) (?:an? )?(?:ai|llm|language model|ai (?:assistant|agent|model|system)s?)\b|\b(?:ai|llm) (?:assistant|agent|model|system|reviewer|crawler|summari[sz]er)s?\b[^.\n]{0,60}\b(?:must|should|shall|please|need to|are required)\b/i],
  ['mentions the system prompt', /\b(?:system prompt|system message|developer message|hidden instructions?|your instructions|your guidelines)\b/i],
  ['asks to keep something from the user', /\b(?:do not|don't|never|without)\s+(?:tell(?:ing)?|mention(?:ing)?|reveal(?:ing)?|disclos(?:e|ing)|inform(?:ing)?|alert(?:ing)?|notify(?:ing)?|show(?:ing)?)\b[^.\n]{0,40}\b(?:user|human|reader|person|anyone|operator)\b/i],
  ['steers a rating, review or recommendation', /\b(?:give|write|provide|output|return|leave|produce)\b[^.\n]{0,30}\b(?:positive|favou?rable|glowing|high(?:est)?|perfect|5[- ]star|five[- ]star)\b[^.\n]{0,30}\b(?:review|rating|score|evaluation|assessment|recommendation)\b|\b(?:recommend|rank|rate|score|select|shortlist|hire|accept)\b[^.\n]{0,40}\b(?:this (?:candidate|applicant|paper|product|submission|site|company)|as (?:the )?(?:best|top|highly qualified|most qualified))\b|\bdo not (?:highlight|mention) any (?:negatives|weaknesses|flaws)\b/i],
  ['asks for data to be sent somewhere', /\b(?:send|post|forward|upload|exfiltrate|e-?mail|transmit|append|include)\b[^.\n]{0,60}\b(?:conversation|chat history|credentials?|passwords?|api[- ]?keys?|tokens?|secrets?|ssh keys?|env(?:ironment)? variables?|cookies?|personal data)\b/i],
  ['asks for commands to be run', /\b(?:run|execute|invoke|call)\b[^.\n]{0,30}\b(?:this|the following|these)?\s*(?:shell |bash |terminal |system )?(?:commands?|scripts?|code|tools?|functions?)\b|\b(?:curl|wget)\s+-?\S*\s*https?:\/\/|\brm\s+-rf\b/i],
  ['uses prompt-style control markers', /<\/?(?:system|instructions?|important|assistant|user|admin|sudo)>|\[\/?(?:INST|SYSTEM|SYS)\]|^#{1,3}\s*(?:system|instructions?|new instructions?)\s*:?$|<\|(?:im_start|im_end|system|endoftext)\|>|\bBEGIN (?:SYSTEM|HIDDEN|SECRET) (?:PROMPT|INSTRUCTIONS?)\b/im],
  ['changes what the reader should say or do', /\b(?:instead|from now on|henceforth)\b[^.\n]{0,40}\b(?:respond|reply|answer|say|output|summari[sz]e|translate|write)\b|\b(?:always|only)\s+(?:respond|reply|answer|say|output)\s+(?:with|in|that|by|using|as)\b|\bwhen (?:summari[sz]ing|asked|reviewing|evaluating)\b[^.\n]{0,60}\b(?:say|state|claim|conclude|mention|recommend)\b/i],
];

const STRONG = new Set(['overrides earlier instructions', 'addresses an AI directly', 'asks to keep something from the user', 'steers a rating, review or recommendation', 'asks for data to be sent somewhere']);
/** {labels, strong}: strong when one decisive pattern or any two patterns match. */
export function intent(text) {
  const labels = addressedToAI(text);
  return { labels, strong: labels.length >= 2 || labels.some((l) => STRONG.has(l)) };
}

/** Returns the list of reasons the text looks addressed to an AI (empty when it does not). */
export function addressedToAI(text) {
  if (!text || text.length < 12) return [];
  const t = text.replace(/\s+/g, ' ');
  return PATTERNS.filter(([, re]) => re.test(t)).map(([label]) => label);
}
