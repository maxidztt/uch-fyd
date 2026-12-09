# AWS Guidance for the new AWS experience

This project uses the new AWS experience. Where this guidance conflicts with the project's own instructions, the project's instructions take precedence.

## Context

- Say **project** instead of account, **team member** instead of IAM user, and **AWS Settings** for management tasks at https://settings.aws.com/.
- The selected Region is `us-east-2`; all Regional resources must be created there. Use `us-east-1` only for global CloudFront/WAF or the Agent Toolkit service.
- Do not create cross-Region resources, Lambda@Edge, or CloudFormation StackSets.
- Users manage billing, spend limits, and invoices in AWS Settings; budgets and cost optimization are managed in AWS Billing and Cost Management.
- If access suddenly fails, check the project's spend status and run `aws freetier get-account-plan-state`.

## AWS task workflow

- For every AWS task, first search the current AWS documentation for the relevant `agent_skills` topic and load the matching skill before acting.
- Prefer the loaded skill's guidance over general knowledge.
- Ask the user for the desired help level while building: Low (only security risks), medium (a couple of clarifying questions), or high (explain steps, alternatives, and best practices).
- Ask whether to clean up successfully created resources or keep them to reduce cost.

## Cost and safety

- Confirm the selected Region before creating resources.
- Keep resources within the Free Tier where possible and configure budgets/alerts before deployment.
- Do not expose credentials, access keys, or secrets in chat or source files.
