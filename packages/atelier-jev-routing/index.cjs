'use strict'

const provider = { ...require('./provider.cjs'), route: require('./routing.cjs').routeWithJev }

function activate(context) {
  context.features.register('jev-routing', provider)
}

module.exports = { activate }
