# Auto Reflect

Enable this extension in a workspace to review completed tasks. It needs the Atelier host with the reflect feature and a configured model. New completions and the host startup sweep automatically use up to one light model request per task with signals, subject to the workspace daily limit. The configured model receives the task context and feedback collected by the host. Empty tasks cost no requests.

In task details, select individual suggestions and their instruction layers. Sending opens a project chat for review. Nothing is preselected. The extension never writes instructions directly. Existing reviews and selections remain in the workspace database when disabled.
