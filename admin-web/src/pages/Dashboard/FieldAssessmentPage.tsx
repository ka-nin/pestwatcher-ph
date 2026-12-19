import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { scanFieldPhoto, type FieldAssessment, type FieldAssessmentDay, type GrowthStage, type LguUser, type PhotoScan } from '../../lib/api'
import { ASSUMED_GROWTH_STAGE, RISK_TONE } from '../../lib/etl'
import Dropdown from '../../components/Dropdown'
import './FieldAssessmentPage.css'

const GROWTH_STAGES: GrowthStage[] = ['Seedling', 'Tillering', 'Elongation', 'Panicle', 'Flowering', 'Ripening']

// A cell at or above this share is drawn at full strength; the scale is capped
// because the model's cell values are small percentages.
const CELL_FULL_PCT = 3

function cellColour(value: number, hasDamage: boolean) {
  if (!hasDamage) return 'rgba(0, 0, 0, 0)'
  const strength = Math.min(1, 0.25 + value / CELL_FULL_PCT)
  return `rgba(214, 69, 65, ${strength * 0.55})`
}

const ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const SIZE_UNITS = ['ha', 'm2'] as const
type SizeUnit = (typeof SIZE_UNITS)[number]
const M2_PER_HA = 10_000
const UNIT_LABEL: Record<SizeUnit, string> = { ha: 'hectares', m2: 'm²' }

// With a field size (typed, or read from drone data) the area is that size x the damaged share, shown in
// the unit it was entered in. Without one, a photo has no scale of its own, so the server estimates the
// ground area from the lens and an ASSUMED camera height and tilt: a rough range, in m². A typed size replaces it.
function formatArea(ha: number, unit: SizeUnit) {
  if (unit === 'm2') {
    const m2 = ha * M2_PER_HA
    return `${(m2 < 10 ? Number(m2.toFixed(1)) : Math.round(m2)).toLocaleString()} m²`
  }
  return `${Number(ha.toFixed(4))} ha`
}

function formatM2(m2: number) {
  return `${(m2 < 10 ? Number(m2.toFixed(1)) : Math.round(m2)).toLocaleString()} m²`
}

function areaValue(r: FieldAssessment, selectedDay: FieldAssessmentDay | null, unit: SizeUnit) {
  const ha = selectedDay?.affected_hectares ?? r.affected_hectares
  if (ha != null) return formatArea(ha, unit)
  const m2 = selectedDay?.affected_area_m2 ?? r.affected_area_m2
  return m2 != null ? `~${formatM2(m2)}` : 'n/a'
}

function areaNote(r: FieldAssessment, selectedDay: FieldAssessmentDay | null, unit: SizeUnit) {
  if ((selectedDay?.affected_hectares ?? r.affected_hectares) != null && r.field_size_ha != null) {
    return `of ${formatArea(r.field_size_ha, unit)}${r.field_size_source === 'photo_metadata' ? ' (from drone data)' : ' (entered)'}`
  }
  if (r.affected_area_m2 != null) {
    const range =
      !selectedDay || selectedDay.is_measured
        ? `Between ${formatM2(r.affected_area_m2_low ?? 0)} and ${formatM2(r.affected_area_m2_high ?? 0)} of the ~${formatM2(r.visible_area_m2 ?? 0)} seen in the photo`
        : 'Projected from the photo estimate'
    return `${range}. Assumes the camera height and tilt; enter the actual field size to correct it`
  }
  return 'Enter the field size to get the affected area'
}

function dayLabel(dateStr: string, isMeasured: boolean) {
  const d = new Date(dateStr + 'T00:00:00')
  const label = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return isMeasured ? `${label} (today)` : label
}

function dateRangeLabel(days: FieldAssessmentDay[]) {
  const first = new Date(days[0].date + 'T00:00:00')
  const last = new Date(days[days.length - 1].date + 'T00:00:00')
  const sameYear = first.getFullYear() === last.getFullYear()
  const firstLabel = first.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' })
  const lastLabel = last.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  return `${firstLabel} – ${lastLabel}`
}

interface FieldAssessmentPageProps {
  user: LguUser
}

function FieldAssessmentPage({ user }: FieldAssessmentPageProps) {
  const [file, setFile] = useState<File | null>(null)
  const [fieldSize, setFieldSize] = useState('')
  const [unit, setUnit] = useState<SizeUnit>('ha')
  const [growthStage, setGrowthStage] = useState<GrowthStage>(ASSUMED_GROWTH_STAGE)
  const [scan, setScan] = useState<PhotoScan | null>(null)
  const [selectedDayIndex, setSelectedDayIndex] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const previewUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }, [previewUrl])

  const typed = fieldSize.trim() === '' ? null : Number(fieldSize)
  const sizeInvalid = typed != null && (!Number.isFinite(typed) || typed <= 0)
  const sizeNumber = typed == null ? null : unit === 'm2' ? typed / M2_PER_HA : typed

  const inputRef = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)

  function selectPhoto(next: File | null) {
    setFile(next)
    setScan(null)
    setError('')
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    setDragOver(false)
    const dropped = e.dataTransfer.files[0]
    if (!dropped || busy) return
    if (ACCEPTED_TYPES.includes(dropped.type)) selectPhoto(dropped)
    else setError('Use a JPG, PNG or WebP photo.')
  }

  function removePhoto() {
    selectPhoto(null)
    if (inputRef.current) inputRef.current.value = ''
  }

  const dropHandlers = {
    onDragOver: (e: DragEvent) => {
      e.preventDefault()
      setDragOver(true)
    },
    onDragLeave: () => setDragOver(false),
    onDrop,
  }

  async function run() {
    if (!file || sizeInvalid) return
    setBusy(true)
    setError('')
    setScan(null)
    setSelectedDayIndex(0)
    try {
      setScan(await scanFieldPhoto(file, sizeNumber, user.municipality, growthStage))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Photo scan failed.')
    } finally {
      setBusy(false)
    }
  }

  const result: FieldAssessment | null = scan?.field_assessment ?? null
  const ok = result?.status === 'ok'
  const pestName = scan?.pest_detected === 'BPH' ? 'Brown Planthopper (BPH)' : scan?.pest_detected === 'RSB' ? 'Rice Stem Borer (RSB)' : null
  // Damage photos (stem borer, hopperburn) carry a per-day projection of their own reading. A photo with
  // insects in it has no damage reading, so its outlook is the BiLSTM forecast alone.
  const forecastPoints = scan?.forecast?.status === 'ok' ? scan.forecast.points : []
  const daily: FieldAssessmentDay[] | null =
    result?.daily ??
    (forecastPoints.length
      ? forecastPoints.map((p, i) => ({
          date: p.date,
          is_measured: i === 0,
          pest_level: p.predicted_value,
          risk_level: p.risk_level,
          severity_pct: null,
          spread_pct: null,
          affected_hectares: null,
          affected_area_m2: null,
          high_possible: p.high_possible ?? null,
        }))
      : null)
  const forecastOnly = !result?.daily && daily !== null
  const selectedDay: FieldAssessmentDay | null = daily?.[selectedDayIndex] ?? null
  const selectedPoint = forecastOnly ? forecastPoints[selectedDayIndex] ?? null : null

  // The backend only scales the photo's AGGREGATE severity/spread per day — it has
  // no per-cell projection. Re-derive the same scale factor the server already
  // applied to severity_pct (rather than recomputing the BiLSTM ratio/cap client
  // side) and apply it uniformly to every cell, so the overlay's existing spatial
  // pattern dims/brightens together with the day picker instead of inventing a new
  // spatial prediction. cell_has_damage stays fixed to today's reading: the model
  // never judged which cells will cross the damage threshold on a future day.
  const cellScale =
    !selectedDay || selectedDay.is_measured || !result?.pct_affected
      ? 1
      : (selectedDay.severity_pct ?? 0) / result.pct_affected
  const scaledCellValues = result ? result.cell_values.flat().map((v) => v * cellScale) : []
  return (
    <div className="fa-page">
      <section className="panel fa-header">
        <div className="panel-head">
          <div>
            <div className="panel-title">Field Assessment</div>
            <div className="panel-subtitle">
              Upload a photo: the pest is identified automatically, then counted (planthoppers) or assessed for damage (stem borer)
            </div>
          </div>
          <span className="badge badge-yellow">Estimate · not verified</span>
        </div>
      </section>

      <div className={`fa-layout${scan ? ' has-results' : ''}`}>
        <section className="panel fa-panel">
          <div className="fa-field">
            <label htmlFor="fa-photo">Field photo</label>
            <input
              ref={inputRef}
              id="fa-photo"
              type="file"
              accept={ACCEPTED_TYPES.join(',')}
              hidden
              onChange={(e) => selectPhoto(e.target.files?.[0] ?? null)}
            />
            {file ? (
              <div className="fa-file">
                <div className="fa-file-meta">
                  <span className="fa-file-name" title={file.name}>{file.name}</span>
                  <span className="fa-file-size">{(file.size / 1024).toFixed(0)} KB</span>
                </div>
                <button type="button" className="fa-link-btn" disabled={busy} onClick={() => inputRef.current?.click()}>
                  Change
                </button>
                <button type="button" className="fa-link-btn fa-link-btn-danger" disabled={busy} onClick={removePhoto}>
                  Remove
                </button>
              </div>
            ) : (
              <button
                type="button"
                className={`fa-dropzone${dragOver ? ' is-dragover' : ''}`}
                onClick={() => inputRef.current?.click()}
                {...dropHandlers}
              >
                <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 16V4" />
                  <path d="m7 9 5-5 5 5" />
                  <path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
                </svg>
                <span className="fa-dropzone-title">Click to upload or drag a photo here</span>
                <span className="fa-dropzone-hint">JPG, PNG or WebP</span>
              </button>
            )}
          </div>
          <div className="fa-field">
            <label htmlFor="fa-size">Field size (optional)</label>
            <div className="fa-size-row">
              <input
                id="fa-size"
                type="number"
                min="0"
                step="any"
                placeholder={unit === 'ha' ? 'e.g. 1.5' : 'e.g. 5000'}
                value={fieldSize}
                onChange={(e) => setFieldSize(e.target.value)}
              />
              <Dropdown ariaLabel="Field size unit" value={unit} options={SIZE_UNITS} getLabel={(u) => UNIT_LABEL[u]} onChange={setUnit} />
            </div>
            <span className="fa-hint">Optional. Without it the area is estimated from the photo (a rough range that assumes the camera height and tilt). Enter the actual size to correct it.</span>
            {sizeInvalid && <span className="fa-error">Enter a size above 0.</span>}
          </div>
          <div className="fa-field">
            <label htmlFor="fa-growth-stage">Growth stage</label>
            <Dropdown id="fa-growth-stage" value={growthStage} options={GROWTH_STAGES} onChange={setGrowthStage} />
            <span className="fa-hint">Used with {user.municipality}'s weather for the 14-day outlook below.</span>
          </div>
          <button className="fa-run" disabled={!file || busy || sizeInvalid} onClick={run}>
            {busy ? 'Scanning…' : 'Scan photo'}
          </button>
          {error && <p className="fa-error">{error}</p>}
        </section>

        <section className="panel fa-panel fa-photo-panel" {...dropHandlers}>
          {!previewUrl && (
            <div className={`fa-empty${dragOver ? ' is-dragover' : ''}`}>
              <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <circle cx="9" cy="10" r="1.6" />
                <path d="m4 18 5-5 4 4 3-3 4 4" />
              </svg>
              <strong>Choose a field photo to begin</strong>
              <span>The photo and the damaged cells will show here.</span>
            </div>
          )}
          {previewUrl && (
            <div className="fa-photo-wrap">
              <img src={previewUrl} alt="Field photo" className="fa-photo" />
              {ok && (
                <div
                  className="fa-overlay"
                  style={{ gridTemplateColumns: `repeat(${result!.cols}, 1fr)`, gridTemplateRows: `repeat(${result!.rows}, 1fr)` }}
                >
                  {scaledCellValues.map((v, i) => (
                    <div key={i} className="fa-cell" style={{ background: cellColour(v, result!.cell_has_damage.flat()[i]) }} title={`${v.toFixed(2)}% of this cell`}>
                      {result!.cell_has_damage.flat()[i] && <span>{v.toFixed(1)}%</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {previewUrl && ok && (
            <p className="fa-legend">
              <i /> Cells the model judges to contain damage
              {selectedDay && !selectedDay.is_measured && ' — shading scaled to the selected day\'s projection, same cells as today\'s photo'}
            </p>
          )}
        </section>

        {scan && (
          <div className="fa-results">
          {scan && (
            <section className="panel fa-panel">
              <div className="fa-metric-label">Detected automatically</div>
              <div className="fa-metric-value">{pestName ?? 'No tracked pest'}</div>
              <p className="fa-caveat">{scan.message}</p>
              {scan.estimated_count != null && (
                <div className="fa-metrics">
                  <div className="fa-metric">
                    <div className="fa-metric-label">Estimated count</div>
                    <div className="fa-metric-value">{scan.estimated_count?.toFixed(1) ?? 'n/a'}</div>
                    <div className="fa-metric-note">hoppers per hill (AI estimate)</div>
                  </div>
                  <div className="fa-metric">
                    <div className="fa-metric-label">Coverage</div>
                    <div className="fa-metric-value">{scan.estimated_coverage_pct?.toFixed(0) ?? 'n/a'}%</div>
                    <div className="fa-metric-note">of the photo affected</div>
                  </div>
                  <div className="fa-metric">
                    <div className="fa-metric-label">Risk</div>
                    <div className="fa-metric-value">{scan.risk_level ?? 'n/a'}</div>
                    <div className="fa-metric-note">from detection confidence</div>
                  </div>
                </div>
              )}
            </section>
          )}

          {daily && (
            <section className="panel fa-panel">
              <div className="fa-day-head">
                <div>
                  <div className="panel-title">14-day outlook</div>
                  <div className="fa-day-range">{dateRangeLabel(daily)}</div>
                </div>
                {!selectedDay?.is_measured && <span className="badge badge-yellow">{forecastOnly ? 'BiLSTM forecast' : "Projected from today's photo"}</span>}
              </div>
              <div className="fa-day-strip">
                {daily.map((d, i) => (
                  <button
                    key={d.date}
                    type="button"
                    className={`fa-day-btn${i === selectedDayIndex ? ' is-selected' : ''}`}
                    onClick={() => setSelectedDayIndex(i)}
                  >
                    <span className="fa-day-label">{dayLabel(d.date, d.is_measured)}</span>
                    <span className={`fa-day-risk fa-day-risk-${RISK_TONE[d.risk_level]}`}>{d.risk_level}</span>
                    {d.high_possible && d.risk_level !== 'High' && (
                      <span className="fa-day-warning" title="The top of the forecast range reaches the High threshold: scout this field">
                        High possible
                      </span>
                    )}
                  </button>
                ))}
              </div>
              {daily.some((d) => d.high_possible && d.risk_level !== 'High') && (
                <p className="fa-caveat">
                  "High possible": the forecast itself is below the High threshold, but the top of its 80% range reaches
                  it. Scout the field on those days; the risk level still follows the ETL (Table 2).
                </p>
              )}
            </section>
          )}

          {forecastOnly && selectedDay && (
            <section className="panel fa-panel">
              <div className="fa-metrics">
                <div className="fa-metric">
                  <div className="fa-metric-label">Forecast pest level</div>
                  <div className="fa-metric-value">{selectedDay.pest_level.toFixed(2)}</div>
                  <div className="fa-metric-note">
                    {selectedPoint?.predicted_low != null && selectedPoint?.predicted_high != null
                      ? `hoppers/hill, 80% band ${selectedPoint.predicted_low.toFixed(1)} to ${selectedPoint.predicted_high.toFixed(1)}`
                      : 'hoppers/hill (BiLSTM forecast)'}
                  </div>
                </div>
                <div className="fa-metric">
                  <div className="fa-metric-label">Risk</div>
                  <div className={`fa-metric-value fa-risk-${RISK_TONE[selectedDay.risk_level]}`}>{selectedDay.risk_level}</div>
                  <div className="fa-metric-note">{selectedDay.is_measured ? "today's forecast" : 'forecast for this day'}</div>
                </div>
              </div>
              <p className="fa-caveat">
                The forecast comes from the weather of the 14 days before each date and the growth stage
                {scan?.forecast_reflects_this_photo ? ", with this photo's estimated count as its latest observation" : ''}. It is
                the model's estimate, not a copy of the photo
                {scan?.estimated_count != null ? ` (which counted ${scan.estimated_count.toFixed(1)} hoppers per hill)` : ''}, so
                today's value can differ from the count. A technologist must confirm it.
              </p>
            </section>
          )}

          {ok && (
            <section className="panel fa-panel">
              <div className="fa-metrics">
                <div className="fa-metric">
                  <div className="fa-metric-label">Severity</div>
                  <div className="fa-metric-value">{(selectedDay?.severity_pct ?? result!.pct_affected)?.toFixed(2)}%</div>
                  <div className="fa-metric-note">{result?.pest === 'BPH' ? 'of the plants in view are dried' : 'of the photo covered by damage'}</div>
                </div>
                <div className="fa-metric">
                  <div className="fa-metric-label">Spread</div>
                  <div className="fa-metric-value">{(selectedDay?.spread_pct ?? result!.cells_affected_pct)?.toFixed(0)}%</div>
                  <div className="fa-metric-note">of the field's grid cells show damage</div>
                </div>
                <div className="fa-metric">
                  <div className="fa-metric-label">Affected area</div>
                  <div className="fa-metric-value">{areaValue(result!, selectedDay, unit)}</div>
                  <div className="fa-metric-note">{areaNote(result!, selectedDay, unit)}</div>
                </div>
                <div className="fa-metric">
                  <div className="fa-metric-label">Pest count</div>
                  <div className="fa-metric-value">{selectedDay ? selectedDay.pest_level.toFixed(2) : result!.severity_where_present_pct?.toFixed(2)}</div>
                  <div className="fa-metric-note">
                    {selectedDay
                      ? result!.pest === 'RSB' ? '% damage (BiLSTM forecast)' : 'hoppers/hill (BiLSTM forecast)'
                      : 'severity where present, average over affected cells'}
                  </div>
                </div>
                {selectedDay && (
                  <div className="fa-metric">
                    <div className="fa-metric-label">Risk</div>
                    <div className={`fa-metric-value fa-risk-${RISK_TONE[selectedDay.risk_level]}`}>{selectedDay.risk_level}</div>
                    <div className="fa-metric-note">{selectedDay.is_measured ? "today's forecast" : 'forecast for this day'}</div>
                  </div>
                )}
              </div>
              <p className="fa-caveat">
                {selectedDay?.is_measured
                  ? 'Severity and spread are measured from this photo. '
                  : "Severity, spread and affected area for this day are PROJECTED by scaling today's photo reading with the BiLSTM forecast — not a new measurement. "}
                {result?.pest === 'BPH'
                  ? 'Hopperburn is read from the photo by colour and shape (a large solid dried patch with green plants around it), not by a trained model: a technologist must confirm it. Severity is the dried share of the plants in view.'
                  : 'Estimate from a model trained on synthetic images; a technologist must confirm it. Severity is the share of the photo covered by whiteheads, a stand-in for the percentage of white ears.'}
              </p>
            </section>
          )}
          </div>
        )}
      </div>
    </div>
  )
}

export default FieldAssessmentPage
