"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.nodeFetch = exports.createProjectFaviconService = void 0;
exports.activate = activate;
const project_favicon_1 = require("./project-favicon");
var project_favicon_2 = require("./project-favicon");
Object.defineProperty(exports, "createProjectFaviconService", { enumerable: true, get: function () { return project_favicon_2.createProjectFaviconService; } });
Object.defineProperty(exports, "nodeFetch", { enumerable: true, get: function () { return project_favicon_2.nodeFetch; } });
function activate(context) {
    const services = new Set();
    let disposed = false;
    context.onDispose(() => {
        disposed = true;
        for (const service of services)
            service.dispose();
        services.clear();
    });
    context.features.register('project-favicons', {
        createProjectFaviconService(host) {
            const service = (0, project_favicon_1.createProjectFaviconService)(host);
            if (disposed) {
                service.dispose();
                return service;
            }
            const dispose = service.dispose;
            service.dispose = () => { if (services.delete(service))
                dispose(); };
            services.add(service);
            return service;
        }
    });
}
