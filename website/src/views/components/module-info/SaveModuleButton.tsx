import { useState } from 'react';
import classnames from 'classnames';
import { useDispatch, useSelector } from 'react-redux';

import { State } from 'types/state';
import { Module } from 'types/modules';
import { PlannerTime } from 'types/reducers';
import { addPlanToTakeModule, removePlannerModule, setPlaceholderModule } from 'actions/planner';
import { subtractAcadYear } from 'utils/modules';
import {
  EXEMPTION_SEMESTER,
  getSemesterName,
  IBLOCS_SEMESTER,
  PLAN_TO_TAKE_SEMESTER,
  PLAN_TO_TAKE_YEAR,
} from 'utils/planner';
import Modal from 'views/components/Modal';

import styles from './SaveModuleButton.scss';

type Props = {
  module: Pick<Module, 'moduleCode'>;
  className?: string;
  block?: boolean;
};

function getLocation({ year, semester }: PlannerTime, minYear: string) {
  if (semester === EXEMPTION_SEMESTER) return getSemesterName(semester);
  if (semester === IBLOCS_SEMESTER && year === subtractAcadYear(minYear)) return 'iBLOCs';
  return `AY${year} ${getSemesterName(semester)}`;
}

export default function SaveModuleButton({ module: { moduleCode }, block, className }: Props) {
  const dispatch = useDispatch();
  const entry = useSelector(({ planner }: State) =>
    Object.values(planner.modules).find((item) => item.moduleCode === moduleCode),
  );
  const minYear = useSelector(({ planner }: State) => planner.minYear);
  const [pending, setPending] = useState<PlannerTime>();
  const close = () => setPending(undefined);

  function remove(item: PlannerTime) {
    dispatch(
      item.placeholderId ? setPlaceholderModule(item.id, undefined) : removePlannerModule(item.id),
    );
    close();
  }

  function onSelect() {
    if (!entry) {
      dispatch(addPlanToTakeModule(moduleCode));
    } else if (entry.year === PLAN_TO_TAKE_YEAR && entry.semester === PLAN_TO_TAKE_SEMESTER) {
      remove(entry);
    } else {
      setPending(entry);
    }
  }

  const title = `Remove ${moduleCode} from Planner?`;
  return (
    <>
      <div
        className={classnames('btn-group', styles.buttonGroup, className, { 'btn-block': block })}
      >
        <button
          type="button"
          className={classnames('btn btn-outline-primary', { 'btn-block': block })}
          onClick={onSelect}
        >
          {entry ? 'Remove from' : 'Add to'} <br />
          <strong>Planner</strong>
        </button>
      </div>
      {entry && pending === entry && (
        <Modal isOpen onRequestClose={close} contentLabel={title}>
          <h3>{title}</h3>
          <p>
            This will remove {moduleCode} from <strong>{getLocation(entry, minYear)}</strong>.
            {entry.placeholderId && ' The empty placeholder will stay in your planner.'}
          </p>
          <div className="d-flex justify-content-end">
            <button type="button" className="btn btn-outline-secondary mr-2" onClick={close}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger" onClick={() => remove(entry)}>
              Remove from Planner
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
