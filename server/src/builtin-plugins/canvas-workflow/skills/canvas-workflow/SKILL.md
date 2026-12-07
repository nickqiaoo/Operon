---
name: canvas-workflow
description: Create, inspect and run Operon canvas workflows when the user wants an editable node graph.
---

Before updating an existing graph, call workflow_get to read its current version and pass baseVersion to workflow_update; if a conflict is returned, apply your change to the latest graph in the result and call workflow_update again. Use workflow_create with a name, nodes and edges — the workflow is automatically created in the current chat's project (do not pass workspaceId). A node has a unique id, a unique human-readable name, a position with numeric x and y, a type and data. An edge has an id, source and target. Reference upstream output by node name inside double braces. Connect the producer to the consumer. The server validates templates and graph structure when saving.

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

When the user has the workflow open in this chat's canvas panel, or you want them to watch a change, use canvas_get to read it (including unsaved edits) and canvas_edit to change it step by step instead of rewriting it with workflow_update. Node ids you pass to add_node can be used by later ops in the same canvas_edit call. Use layout after adding several nodes. canvas_edit returns validation errors for the resulting graph: fix them with another canvas_edit. If the canvas tools say they can't be used, fall back to workflow_get and workflow_update.
