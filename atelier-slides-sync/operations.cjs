'use strict'

// slides v1 discovery revision 20261217. Method, path, allowed query keys and optional request schema.
exports.scope = 'https://www.googleapis.com/auth/presentations'
exports.base = 'https://slides.googleapis.com/'
exports.routes = {
  'presentations.batchUpdate': ['POST', 'v1/presentations/{presentationId}:batchUpdate', '', 'BatchUpdatePresentationRequest'],
  'presentations.create': ['POST', 'v1/presentations', '', 'Presentation'],
  'presentations.get': ['GET', 'v1/presentations/{presentationId}', 'commentsViewMode'],
  'presentations.pages.get': ['GET', 'v1/presentations/{presentationId}/pages/{pageObjectId}', 'commentsViewMode'],
  'presentations.pages.getThumbnail': ['GET', 'v1/presentations/{presentationId}/pages/{pageObjectId}/thumbnail', 'thumbnailProperties.mimeType thumbnailProperties.thumbnailSize'],
}
