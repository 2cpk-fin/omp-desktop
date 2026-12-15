// Curation for omp's [model] tab.
import type { TabCuration } from "../types";

export const model: TabCuration = {
  tab: "model",
  title: "Models",
  blurb: "Which model does which job, how hard it thinks, and what happens when a model fails.",
  groups: [
    {
      id: "roles",
      title: "Roles and thinking",
      blurb: "Pick a model for each job and how much it reasons before answering.",
      match: [
        "modelRoles",
        "modelRoleStorage",
        "defaultThinkingLevel",
        "providers.autoThinkingMaxEffort",
        "thinkingProgressUpdates",
        "omitThinking",
        "proseOnlyThinking",
        "externalThinking",
      ],
    },
    {
      id: "retry",
      title: "Retries and fallbacks",
      blurb: "What omp does when a request fails or you hit a usage limit.",
      match: ["retry.", "providers.anthropic.serverSideFallback"],
    },
    {
      id: "prewalk",
      title: "Prewalk",
      blurb: "Plan on a strong model, then hand the typing to a cheaper one.",
      match: ["prewalk."],
    },
    {
      id: "advisor",
      title: "Advisor",
      blurb: "A second model that watches each turn and points out mistakes.",
      match: ["advisor."],
    },
    {
      id: "tier",
      title: "Speed tier",
      blurb: "Pay more for faster or more reliable processing, per provider.",
      match: ["tier.", "providers.anthropic.cacheKeepalive"],
    },
    {
      id: "prompt",
      title: "System prompt",
      blurb: "What omp tells the model about itself and your workspace.",
      match: ["personality", "skillful", "includeModelInPrompt", "includeWorkspaceTree", "inlineToolDescriptors"],
    },
    {
      id: "loops",
      title: "Loop guards",
      blurb: "Stop a model that keeps repeating itself.",
      match: ["model.loopGuard.", "model.toolCallLoopGuard."],
    },
    {
      id: "images",
      title: "Images",
      blurb: "How pictures reach models, including ones that cannot see.",
      match: ["images.describeForTextModels", "images.urls."],
    },
    {
      id: "sampling",
      title: "Sampling numbers",
      blurb: "Fine-tuning for randomness and wording; -1 keeps the provider's default.",
      match: ["temperature", "topP", "topK", "minP", "presencePenalty", "repetitionPenalty", "textVerbosity"],
    },
    {
      id: "thinkingDisplay",
      title: "Thinking display",
      blurb: "How the terminal shows the model's reasoning.",
      match: ["hideThinkingBlock", "expandThinkingBlocks"],
      terminalOnly: true,
    },
  ],
  labels: {
    modelRoles: "Model for each role",
    modelRoleStorage: "Where role choices are saved",
    defaultThinkingLevel: "Thinking level",
    "providers.autoThinkingMaxEffort": "Highest automatic thinking",
    thinkingProgressUpdates: "Show progress notes",
    omitThinking: "Skip thinking summaries",
    proseOnlyThinking: "Hide code in thinking",
    externalThinking: "Private scratchpad thinking",
    hideThinkingBlock: "Hide thinking blocks",
    expandThinkingBlocks: "Keep thinking expanded",

    "retry.maxRetries": "Retry attempts",
    "retry.maxDelayMs": "Longest wait between retries",
    "retry.waitForUsageReset": "Wait for usage reset",
    "retry.modelFallback": "Switch to fallback models",
    "retry.fallbackOn": "When to fall back",
    "retry.rateLimitWalksChain": "Fall back on rate limits",
    "retry.usageAwareFallback": "Fall back before limits",
    "retry.usageReservePct": "Usage reserve percent",
    "retry.usageReservePolicy": "When every account is low",
    "retry.fallbackChains": "Fallback chains",
    "retry.fallbackRevertPolicy": "Return to main model",
    "providers.anthropic.serverSideFallback": "Claude safety fallback",

    "prewalk.enabled": "Use prewalk",
    "prewalk.from": "Planning model",
    "prewalk.into": "Hand-off model",
    "prewalk.auto": "Automatic prewalk",
    "prewalk.autoTarget": "Automatic hand-off model",
    "prewalk.escalateTimeoutMs": "Judge wait time",

    "advisor.enabled": "Use the advisor",
    "advisor.syncBacklog": "Wait for advisor reviews",
    "advisor.immuneTurns": "Quiet turns after interrupt",
    "advisor.continueSeverity": "Note level that wakes agent",
    "advisor.reviewMode": "When the advisor reviews",
    "advisor.reviewInterval": "Review every N updates",
    "advisor.maxNotesPerUpdate": "Notes per review",
    "advisor.evictStaleResults": "Drop old review output",

    "tier.openai": "OpenAI speed tier",
    "tier.anthropic": "Claude speed tier",
    "tier.google": "Gemini speed tier",
    "tier.devin": "Devin speed tier",
    "tier.subagent": "Subagent speed tier",
    "tier.advisor": "Advisor speed tier",
    "providers.anthropic.cacheKeepalive": "Keep Claude cache warm",

    personality: "Personality",
    skillful: "List skills in prompt",
    includeModelInPrompt: "Tell model its name",
    includeWorkspaceTree: "Include folder tree",
    inlineToolDescriptors: "Tool descriptions in prompt",

    "model.loopGuard.enabled": "Detect reasoning loops",
    "model.loopGuard.checkAssistantContent": "Check replies for loops",
    "model.loopGuard.toolCallReminder": "Gemini tool reminder",
    "model.toolCallLoopGuard.enabled": "Detect repeated tool calls",
    "model.toolCallLoopGuard.threshold": "Repeats before correcting",
    "model.toolCallLoopGuard.exemptTools": "Tools allowed to repeat",

    "images.describeForTextModels": "Describe images for text models",
    "images.urls.enabled": "Send images as links",
    "images.urls.backends": "Image link hosts",
    "images.urls.command": "Custom upload command",
    "images.urls.publicBaseUrl": "Public base URL",
    "images.urls.ttlHours": "Link lifetime in hours",
    "images.urls.bindHost": "Image server host",
    "images.urls.sshTarget": "SSH forward target",
    "images.urls.sshRemotePort": "SSH remote port",

    temperature: "Temperature",
    topP: "Top P cutoff",
    topK: "Top K tokens",
    minP: "Minimum probability",
    presencePenalty: "Presence penalty",
    repetitionPenalty: "Repetition penalty",
    textVerbosity: "OpenAI reply length",
  },
  hints: {
    modelRoles:
      "A role is a job, such as default, smol (quick and cheap), slow (careful), plan or task. Pick a model for each one.",
    modelRoleStorage: "Save role choices for every project, or only for the open project.",
    defaultThinkingLevel: "How long the model reasons before it answers. Higher is smarter but slower and costs more. Auto picks per task.",
    "providers.autoThinkingMaxEffort": "The most effort Auto may choose. xhigh leaves max for when you ask for it.",
    externalThinking: "Turns off the model's built-in reasoning and gives it a private notepad instead.",
    "retry.maxRetries": "How many times omp retries a failed request before giving up.",
    "retry.modelFallback": "When a model keeps failing, try the next model in its fallback chain.",
    "retry.fallbackChains":
      "A fallback chain is a backup list: if a model fails, omp tries these in order. Keys are roles or models.",
    "retry.fallbackRevertPolicy": "After a fallback, go back to the main model once its cooldown ends, or stay on the backup.",
    "prewalk.enabled":
      "Prewalk: the main model reads the code and makes a plan, then a cheaper model does the edits.",
    "prewalk.into": "The cheaper model that takes over at the first edit. @smol means your smol role.",
    "prewalk.auto": "Let a judge model decide per task whether prewalk is worth it.",
    "advisor.enabled": "The advisor is a second model that reads along and adds notes when it sees a problem.",
    "advisor.reviewMode": "Review every turn, or only the final answer.",
    "tier.anthropic": "Priority turns on fast mode for supported Claude models. It costs more.",
    "tier.subagent": "Inherit uses the same tiers as the main agent.",
    personality: "The tone the agent writes in.",
    skillful: "Lists your skills in every prompt. Turn off to save context.",
    temperature: "Randomness of wording: 0 is predictable, 1 is creative, -1 lets the provider choose.",
    omitThinking: "Ask the provider not to send thinking summaries at all, where it supports that.",
    proseOnlyThinking: "Replace code in thinking summaries with an ellipsis.",
    thinkingProgressUpdates:
      "Show the model's short progress notes between steps instead of thinking summaries. Recent Claude models only.",
    "retry.maxDelayMs":
      "Longest wait in milliseconds before a retry. If a retry would wait longer, the request fails instead. 0 means no limit.",
    "retry.waitForUsageReset":
      "Also wait for a 5-hour or weekly limit to reset, past the longest wait. Helpers wait too, so avoid it for unattended runs.",
    "retry.fallbackOn": "Which failures may switch to a backup model: any, only usage limits, or all except usage limits.",
    "retry.rateLimitWalksChain":
      "On a rate limit, move to backup models right away instead of using up every retry on the limited model first.",
    "retry.usageAwareFallback":
      "Switch to another account or backup model before a coding plan runs out, not after. Plain API keys are not affected.",
    "retry.usageReservePct": "A coding plan with less than this percent left counts as nearly used up.",
    "retry.usageReservePolicy": "What to do when every account for this provider is nearly used up.",
    "providers.anthropic.serverSideFallback":
      "When Anthropic's safety check blocks a Claude Fable 5 or Mythos 5 request, retry it on Claude Opus 5.",
    "prewalk.from": "The model or role that does the planning. @default means your default role.",
    "prewalk.autoTarget":
      "The cheaper model automatic prewalk hands the edits to. @initial (Escalate only) hands back to the starting model.",
    "prewalk.escalateTimeoutMs":
      "How long, in milliseconds, Escalate waits for the judge. A slower answer keeps the task on the current model.",
    "advisor.syncBacklog":
      "Pause the main agent until the advisor catches up. Numbers wait up to 30 seconds; strict waits for every review.",
    "advisor.immuneTurns":
      "After the advisor interrupts, its next concerns wait quietly for this many turns. Blockers still interrupt.",
    "advisor.continueSeverity":
      "How serious a note must be to wake the agent after it has finished. Smaller notes wait for your next message.",
    "advisor.reviewInterval": "Review every Nth update. 1 reviews every update; skipped ones go into the next review.",
    "advisor.maxNotesPerUpdate": "Most advice notes the advisor may add per review. Blockers do not count.",
    "advisor.evictStaleResults":
      "Replace the advisor's file reads from older reviews with a short placeholder. The latest review is kept.",
    "tier.openai": "Processing speed for OpenAI and Codex models, also through OpenRouter. None sends no tier.",
    "tier.google": "Processing speed for Gemini models, also through OpenRouter. None sends no tier.",
    "tier.devin": "Priority uses a Devin model's fast version where one exists, like /fast does.",
    "tier.advisor": "Speed tier for the advisor. Inherit copies the main agent's tiers; none uses standard processing.",
    "providers.anthropic.cacheKeepalive":
      "Keep a Claude subscription's 1-hour prompt cache alive while you work, where your account offers it.",
    includeModelInPrompt: "Tell the agent which model it is running on.",
    includeWorkspaceTree:
      "Add your project's folder tree to the prompt. When files change, the prompt cache cannot be reused across sessions.",
    inlineToolDescriptors:
      "Put full tool descriptions in the system prompt once instead of in each tool. Auto does this for Gemini only.",
    "model.loopGuard.enabled": "Notice when the model's thinking or reply starts repeating itself in a loop.",
    "model.loopGuard.checkAssistantContent": "Also watch the model's written replies for loops, not just its thinking.",
    "model.loopGuard.toolCallReminder":
      "When Gemini keeps planning without acting, cut it off and remind it to use a tool. Needs loop detection on.",
    "model.toolCallLoopGuard.enabled":
      "When the agent repeats the same tool calls turn after turn, send it a note to change course.",
    "model.toolCallLoopGuard.threshold": "How many repeats in a row before the agent gets that note.",
    "model.toolCallLoopGuard.exemptTools": "Tools that may repeat in a row without counting as a loop, such as wait.",
    "images.describeForTextModels":
      "When a model cannot see images, another model describes the picture for it instead of dropping it.",
    "images.urls.enabled":
      "Upload images and send providers a short link instead of the whole image. Sends the image itself if uploads fail.",
    "images.urls.backends": "Where images are uploaded, tried in order.",
    "images.urls.command": "Your own upload command; {file} is the image path. The last URL it prints is used.",
    "images.urls.publicBaseUrl": "Public address in front of the image server. Required for ssh, optional for direct serving.",
    "images.urls.ttlHours":
      "How long local image links work after a conversation last sent them. 0 keeps them while the image server runs.",
    "images.urls.bindHost": "Address the image server listens on: 127.0.0.1 for tunnels, 0.0.0.0 to serve directly.",
    "images.urls.sshTarget": "The user@host the image server is forwarded to over ssh.",
    "images.urls.sshRemotePort": "Port on the remote host where the ssh forward listens.",
    topP: "Only pick from the most likely words that add up to this share (0 to 1). -1 lets the provider choose.",
    topK: "Only pick from this many most likely words. -1 lets the provider choose.",
    minP: "Skip words below this likelihood (0 to 1). -1 lets the provider choose.",
    presencePenalty: "Higher pushes the model away from words it has already used. -1 lets the provider choose.",
    repetitionPenalty: "Higher discourages repeating the same words. -1 lets the provider choose.",
    textVerbosity: "How long OpenAI and Codex replies are: low, medium or high.",
  },
};
