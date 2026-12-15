import { PreviewMonitor } from '../components/PreviewMonitor';
import { Timeline } from '../components/Timeline';

/** The Edit workspace: program monitor on top, multitrack timeline below. */
export function EditWorkspace() {
  return (
    <div className="edit-root">
      <div className="edit-monitor">
        <PreviewMonitor />
      </div>
      <div className="edit-timeline">
        <Timeline />
      </div>
    </div>
  );
}
