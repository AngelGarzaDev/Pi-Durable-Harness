// Fixed guidance rendered as the `<delegation>` system-prompt section while the delegate
// extension is selected (DG4). Pi Durable has no promptSnippet/promptGuidelines fields, so the
// example call and guidelines live here. The text never changes between requests, so it does not
// disturb prompt caching. delegateOffStub() has no sections, and a child has `delegate` removed,
// so neither ever sees this.
export const DELEGATION_GUIDANCE = [
	"Delegate to get a focused result in a clean context, or to run independent questions at the same time.",
	"Good times to delegate: orienting in an unfamiliar area, research that spans many files, and an independent review before you call work done.",
	"The subagent sees none of this chat. Write a self-contained task: goal, file paths, constraints, and what to return.",
	"For changes you make yourself, delegate the investigation or review, and stay the only one who edits.",
	"A failed or timed-out answer means that work is missing. Account for every delegate before you finish.",
	"Background subagents (delegate with background:true) keep running while you work and post their answer back into this chat. Call delegate_wait to block on one run, delegate_cancel to stop one, and avoid relying on both wait and the posted report for the same run.",
	"A subagent that runs out of budget ends with an interim report whose last section is NEEDS-MORE: — continue that same child chat with delegate_continue(conversationId, remaining work) instead of starting over (at most 2 continuations, same cached context).",
	'Example: delegate({ agent: "reviewer", task: "Review src/delegate/tool.ts for races in the park/wake path. Report findings with file:line, most severe first." })',
].join("\n");
