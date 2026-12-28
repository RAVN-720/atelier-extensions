'use strict'
const { service } = require('./requests.cjs')

exports.register = (context, connections, authorize) => service(context, {
  base: 'https://api.notion.com/v1/', headers: { 'Notion-Version': '2025-09-03' },
  connections, authorize,
  readPosts: ['search', 'dataSources.query'],
  routes: {
    search: 'POST search',
    'users.list': 'GET users',
    'users.get': 'GET users/{user}',
    'pages.create': 'POST pages',
    'pages.get': 'GET pages/{page}',
    'pages.update': 'PATCH pages/{page}',
    'pages.properties': 'GET pages/{page}/properties/{property}',
    'pages.markdown': 'GET pages/{page}/markdown',
    'pages.updateMarkdown': 'PATCH pages/{page}/markdown',
    'blocks.get': 'GET blocks/{block}',
    'blocks.update': 'PATCH blocks/{block}',
    'blocks.delete': 'DELETE blocks/{block}',
    'blocks.children': 'GET blocks/{block}/children',
    'blocks.append': 'PATCH blocks/{block}/children',
    'databases.create': 'POST databases',
    'databases.get': 'GET databases/{database}',
    'databases.update': 'PATCH databases/{database}',
    'dataSources.create': 'POST data_sources',
    'dataSources.get': 'GET data_sources/{source}',
    'dataSources.update': 'PATCH data_sources/{source}',
    'dataSources.query': 'POST data_sources/{source}/query',
    'comments.list': 'GET comments',
    'comments.create': 'POST comments',
    'comments.get': 'GET comments/{comment}',
  },
})
