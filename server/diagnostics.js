import { makeUuid, nowIso } from './security.js';

export function buildRuleBasedAnalysis(incident, context) {
  const { metric, healthCheck, alerts, deployment } = context;
  const category = incident.category;
  const possibleCauses = [];
  const recommendedActions = [];
  let rootCause = incident.summary;
  let confidence = 0.86;

  if (category === 'CONTAINER_EXIT' || category === 'AVAILABILITY') {
    possibleCauses.push(
      'Application process exited unexpectedly or crashed on startup (non-zero exit code).',
      'Unhandled exception or missing runtime dependency / port bind mismatch inside container.',
      'Container manually or externally stopped while deployment remained registered as active.'
    );
    recommendedActions.push(
      'Trigger controlled RESTART_CONTAINER recovery and verify HTTP 200 readiness.',
      'Inspect recent deployment logs for uncaught exceptions or missing environment variables.',
      'If restarts fail repeatedly, roll back to the latest verified healthy deployment version.'
    );
    rootCause = `Container ${deployment?.container_name || incident.deployment_id} became unavailable (${healthCheck?.health_check_result || 'CONTAINER_STOPPED'}).`;
    confidence = 0.92;
  } else if (category === 'CPU_SATURATION') {
    possibleCauses.push(
      'Runaway CPU-bound loop or synchronous blocking task inside application request handler.',
      'Traffic spike exceeding allocated container CPU quota (0.5 vCPU).',
      'Inefficient serialization or repeated GC pressure under memory constraint.'
    );
    recommendedActions.push(
      'Restart container if CPU remains above critical threshold for sustained intervals.',
      'Verify recent code changes for blocking loops or rollback to previous healthy build.',
      'Review application worker concurrency and CPU limit settings.'
    );
    rootCause = `Sustained CPU saturation detected (${metric?.cpu_percent ?? 0}% >= critical threshold).`;
    confidence = 0.88;
  } else if (category === 'MEMORY_PRESSURE') {
    possibleCauses.push(
      'Unbounded in-memory cache or object retention causing heap growth near container limit.',
      'Large payload buffering without streaming in request pipeline.',
      'Container memory limit (256 MiB) tight for current workload.'
    );
    recommendedActions.push(
      'Execute controlled container restart to reclaim leaked heap memory.',
      'Enable automatic rollback if memory pressure recurs after restart.',
      'Audit recent commits for unbounded arrays, maps, or buffer allocations.'
    );
    rootCause = `Container memory utilization reached critical levels (${metric?.memory_percent ?? 0}%).`;
    confidence = 0.87;
  } else {
    possibleCauses.push(
      'Upstream HTTP health probe returned 5xx or timed out.',
      'Event loop stall or temporary network socket exhaustion inside container.'
    );
    recommendedActions.push(
      'Run live HTTP health probe (VERIFY_HEALTH) to confirm recovery.',
      'Restart container if consecutive HTTP probe failures persist.'
    );
    rootCause = `HTTP availability degradation detected (${healthCheck?.health_check_result || 'HTTP_ERROR'}).`;
  }

  const evidence = [
    `Deployment status: ${deployment?.deployment_status || 'UNKNOWN'}`,
    `Container status: ${metric?.container_status || healthCheck?.container_status || 'unknown'}`,
    `CPU: ${metric?.cpu_percent ?? 0}% | Memory: ${metric?.memory_percent ?? 0}%`,
    `HTTP health: ${healthCheck?.health_check_result || 'N/A'} (status ${healthCheck?.http_status_code ?? 'none'})`,
    `Active alerts linked: ${alerts.length}`,
  ];

  return {
    analysis_id: makeUuid(),
    incident_id: incident.incident_id,
    analyzer_mode: 'deterministic_rule_engine',
    confidence,
    root_cause: rootCause,
    possible_causes: possibleCauses,
    recommended_actions: recommendedActions,
    evidence,
    analyzed_at: nowIso(),
  };
}

export async function analyzeIncidentWithAiOrRules(incident, context) {
  const ruleAnalysis = buildRuleBasedAnalysis(incident, context);
  const openAiKey = (process.env.OPENAI_API_KEY || '').trim();
  if (!openAiKey) {
    return ruleAnalysis;
  }

  try {
    const resp = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${openAiKey}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You are a site reliability engineer. Given container telemetry evidence, return JSON with keys: root_cause (string), possible_causes (string[]), recommended_actions (string[]), confidence (number 0-1).',
          },
          {
            role: 'user',
            content: JSON.stringify({
              incident_title: incident.title,
              category: incident.category,
              severity: incident.severity,
              evidence: ruleAnalysis.evidence,
            }),
          },
        ],
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!resp.ok) return ruleAnalysis;
    const data = await resp.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) return ruleAnalysis;
    const parsed = JSON.parse(content);
    return {
      ...ruleAnalysis,
      analyzer_mode: 'openai_gpt4o_mini',
      root_cause: parsed.root_cause || ruleAnalysis.root_cause,
      possible_causes: Array.isArray(parsed.possible_causes) && parsed.possible_causes.length
        ? parsed.possible_causes
        : ruleAnalysis.possible_causes,
      recommended_actions:
        Array.isArray(parsed.recommended_actions) && parsed.recommended_actions.length
          ? parsed.recommended_actions
          : ruleAnalysis.recommended_actions,
      confidence: typeof parsed.confidence === 'number' ? parsed.confidence : ruleAnalysis.confidence,
    };
  } catch {
    return ruleAnalysis;
  }
}
