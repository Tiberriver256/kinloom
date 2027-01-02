import {
  type ArchivalDiagramLayout,
  type ArchivalTreeModel,
  computeArchivalDiagramLayout,
} from '../../lib/archivalTreeModel.js';

export interface TreeLayoutWorkerRequest {
  readonly requestId: number;
  readonly model: ArchivalTreeModel;
}

export interface TreeLayoutWorkerResponse {
  readonly requestId: number;
  readonly layout: ArchivalDiagramLayout;
}

self.addEventListener('message', (event: MessageEvent<TreeLayoutWorkerRequest>): void => {
  const { requestId, model } = event.data;
  const layout = computeArchivalDiagramLayout(model);
  const response: TreeLayoutWorkerResponse = { requestId, layout };
  self.postMessage(response);
});
