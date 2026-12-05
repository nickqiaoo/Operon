---
name: canvas-workflow
description: Create, inspect and run Operon canvas workflows when the user wants an editable node graph.
---

Use workflow_get before updating an existing graph. Use workflow_create with a name, nodes and edges. A node has a unique id, a unique human-readable name, a position with numeric x and y, a type and data. An edge has an id, source and target. Reference upstream output by node name inside double braces. Connect the producer to the consumer. The server validates templates and graph structure when saving.

| Type | Data and purpose |
| --- | --- |
| input | A constant prompt. Leave prompt empty for a required run-time value. Supply inputs keyed by node id to workflow_run or let the user enter them. |
| template | A template string, for example `{"template":"Hello {{Name}}"}`. |
| ai | providerId, optional modelId and userPrompt. Plugin preferences supply missing provider and model. |
| ai-session | parentNodeId of an upstream AI or session node, and prompt for the next turn in that conversation. |
| shell | command, optional workspace-relative cwd and timeoutMs. |
| code | language set to javascript and code as a function body. Read inputs through the inputs object. |
| http | method and url. Optional headers, body and authentication follow the node editor schema. |
| if | cases with unique ids and condition groups. Connect each edge using its case id as sourceHandle or else for the fallback. |
| iteration | Evaluate an array and execute the body once per element. Set parentId on its body nodes. |
| loop | Set variables, exit condition, maxIterations and output. Body nodes use parentId. |
| subworkflow | workflowId and optional inputs, each with key and value. Recursive calls are invalid. |
| approval | message and optional timeoutMs. A human must decide. |
| end | outputs, each with a key and a template value. |

Keep edges within the same group. Groups cannot contain groups or End nodes. Keep the graph acyclic. After saving, use workflow_open to show the canvas or workflow_run to execute. A run can request input or approval. The host presents those questions. If a bounded wait returns a running status, inspect workflow_run_status with its runId. Do not create a second run to poll an existing one.
