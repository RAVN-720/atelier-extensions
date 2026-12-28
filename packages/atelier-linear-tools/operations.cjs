'use strict'
const { service } = require('./requests.cjs')

// Keep the document in the package. The caller supplies GraphQL variables only.
const issue = 'id identifier title url description priority state { id name } assignee { id name }'
const project = 'id name description url'
const comment = 'id body url'
const documents = {
  viewer: 'query { viewer { id name organization { id name } } }',
  teams: 'query { teams { nodes { id key name } } }',
  users: 'query { users { nodes { id name active } } }',
  states: 'query { workflowStates { nodes { id name type team { key } } } }',
  labels: 'query { issueLabels { nodes { id name } } }',
  cycles: 'query { cycles { nodes { id number name startsAt endsAt } } }',
  'issues.get': 'query($id: String!) { issue(id:$id) { ' + issue + ' comments { nodes { ' + comment + ' } } } }',
  'issues.list': 'query($filter: IssueFilter,$after:String) { issues(first:50,filter:$filter,after:$after) { nodes { ' + issue + ' } pageInfo { hasNextPage endCursor } } }',
  'issues.create': 'mutation($input: IssueCreateInput!) { issueCreate(input:$input) { success issue { ' + issue + ' } } }',
  'issues.update': 'mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id:$id,input:$input) { success issue { ' + issue + ' } } }',
  'issues.archive': 'mutation($id:String!) { issueArchive(id:$id) { success } }',
  'issues.unarchive': 'mutation($id:String!) { issueUnarchive(id:$id) { success } }',
  'comments.create': 'mutation($input: CommentCreateInput!) { commentCreate(input:$input) { success comment { ' + comment + ' } } }',
  'comments.update': 'mutation($id: String!, $input: CommentUpdateInput!) { commentUpdate(id:$id,input:$input) { success comment { ' + comment + ' } } }',
  'comments.delete': 'mutation($id:String!) { commentDelete(id:$id) { success } }',
  'projects.list': 'query($filter: ProjectFilter,$after:String) { projects(first:50,filter:$filter,after:$after) { nodes { ' + project + ' } pageInfo { hasNextPage endCursor } } }',
  'projects.get': 'query($id:String!) { project(id:$id) { ' + project + ' } }',
  'projects.create': 'mutation($input: ProjectCreateInput!) { projectCreate(input:$input) { success project { ' + project + ' } } }',
  'projects.update': 'mutation($id:String!,$input:ProjectUpdateInput!) { projectUpdate(id:$id,input:$input) { success project { ' + project + ' } } }',
  'relations.create': 'mutation($input: IssueRelationCreateInput!) { issueRelationCreate(input:$input) { success } }',
}
exports.register = (context, connections, authorize) => service(context, {
  base: 'https://api.linear.app/', connections, authorize,
  readPosts: Object.keys(documents).filter(name => /^query\b/.test(documents[name])),
  routes: Object.fromEntries(Object.keys(documents).map(name => [name, 'POST graphql'])),
  encode: (operation, variables) => ({ query: documents[operation], variables }),
  checkResponse(result) {
    if (result.errors?.length || !result.data) throw new Error('Linear operation did not complete')
  },
})
