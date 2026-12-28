// Los campos «Carpeta» y «Máquina» de los formularios de twb: el diálogo «Abrir en twb» y los botones de Ajustes.

import { chooseRow, folderNotes, loadNote, loadOf, machineLabel, placeOn, TEMP_KEY, type Choice, type FolderRow, type TwbHost } from "./launchPlace";

interface Props {
  hosts: TwbHost[];
  rows: FolderRow[];
  choice: Choice;
  onChange: (choice: Choice) => void;
  folderId: string;
  hostId: string;
  autoFocus?: boolean;
}

export function PlaceFields({ hosts, rows, choice, onChange, folderId, hostId, autoFocus }: Props) {
  const row = rows.find((r) => r.key === choice.row);
  const place = placeOn(row, choice.host);
  const load = place && loadOf(hosts, place.host);
  const note = load && loadNote(load);
  const groups = [...new Set(rows.flatMap((r) => r.group ?? []))];
  const option = (r: FolderRow) => (
    <option key={r.key} value={r.key}>
      {r.label}
    </option>
  );

  return (
    <>
      <div className="field">
        <label htmlFor={folderId}>Carpeta</label>
        <select id={folderId} value={choice.row} onChange={(e) => onChange(chooseRow(rows.find((r) => r.key === e.target.value), choice, hosts))} autoFocus={autoFocus}>
          <option value="" disabled>
            Elige una carpeta…
          </option>
          {rows.filter((r) => !r.group).map(option)}
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {rows.filter((r) => r.group === g).map(option)}
            </optgroup>
          ))}
        </select>
        {row?.key === TEMP_KEY && <small className="muted">Para usar y tirar: una carpeta nueva cada vez, que se borra al cerrar su espacio.</small>}
        {folderNotes(hosts).map((text) => (
          <small key={text} className="muted">
            {text}
          </small>
        ))}
      </div>
      <div className="field">
        <label htmlFor={hostId}>Máquina</label>
        <select id={hostId} value={place?.host ?? ""} disabled={!row} onChange={(e) => onChange({ ...choice, host: e.target.value, byHand: true })}>
          {!row && <option value="">Elige primero la carpeta</option>}
          {row?.places.map((p) => (
            <option key={p.host} value={p.host}>
              {machineLabel(p, loadOf(hosts, p.host))}
            </option>
          ))}
        </select>
        {place?.path && <small className="muted twb-path">{place.path}</small>}
        {/* Debajo, porque el color de una opción no se ve en todos los navegadores. */}
        {note?.full && <small className="form-error">{note.text}</small>}
      </div>
    </>
  );
}
