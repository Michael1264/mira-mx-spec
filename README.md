# Mira MX Spec

Copyright © 2026 Mirametrics, Inc. All rights reserved.
See LICENSE.txt for license terms.

Mira MX Spec is a browser-based application for viewing and analyzing astronomical spectra in FITS format files, written in plain HTML5,
CSS, and JavaScript (ES modules). It runs on Windows, macOS, and Linux platforms.


## Status

All four steps of the plan are done:

1. ~~Project setup and reading spectra~~
2. ~~Spectrum plot and basic tools: zoom and pan, overlays, smoothing, export (CSV, PNG, FITS)~~
3. ~~Long-slit extraction (aperture, trace, sky subtraction, optimal extraction), and wavelength calibration from arc lines~~
4. ~~Measurement: continuum fitting and normalization, line centroid, FWHM, flux, and equivalent width~~

Since then: **Online data** tools (archive spectra, redshifts, NIST line lists, and standard stars); the sidebar tabs, Settings, cursor readout, and Help of Mira MX; and the User's Guide website.

Later: packaging as a licensed desktop application for Windows, macOS, and Linux.

## Features so far

- Opens `.fits`, `.fit`, `.fts`, `.fits.gz`, and tile-compressed `.fits.fz` files (file picker, drag and drop, or `?file=` in the address); files are read locally and never uploaded
- Finds every spectrum in a file and lists them under **Data › Spectrum**:
  - 1-D images (NAXIS = 1, or NAXIS1 × 1)
  - IRAF "equispec" bands (NAXIS1 × 1 × N), named from the BANDIDn keywords
  - a few spectra stacked as the rows of a short image (fewer than 16 rows)
  - tables with wavelength, flux, and error (or inverse-variance) columns, recognized by name or unit
  - tables whose rows each hold a whole spectrum in array columns (HST x1d style, one row per segment or order)
  - 2-D frames: long-slit spectra and arc lamps, with the dispersion axis from DISPAXIS, a wavelength CTYPE, or the longer axis
- Wavelength scales: linear (CRVALn / CDELTn or CDn_n / CRPIXn, CUNITn), log-linear (CTYPEn `WAVE-LOG`, IRAF `DC-FLAG = 1`, SDSS `COEFF0` / `COEFF1`), tabulated columns (including `loglam`), or pixel numbers when the header has none
- Spectrum plot with axes in the file's units, the error band when the file has errors, and a cursor readout of wavelength, flux (± error) and pixel
- 2-D frames are shown above the plot (zscale, gray), with the dispersion running left to right in line with the plot, and a quick-look sum of a range of rows (the brightest part of the slit, or the whole slit for an arc lamp)
- Zoom and pan: drag a box to zoom (a flat box zooms the wavelength only and fits the flux), right-drag or Shift-drag to pan, the wheel zooms the wavelength axis about the cursor (Ctrl + wheel the flux axis), double-click or F shows everything, Y fits the flux to the wavelengths shown, Backspace goes back, + / − zoom, arrow keys pan. A 2-D frame above the plot follows the wavelength zoom
- Smoothing of the current spectrum: boxcar, Gaussian (FWHM in pixels), Savitzky–Golay (order 2–4), or running median, with the errors carried through and the original drawn faintly behind; blank points stay blank
- Draw as a line, a histogram (steps), or points, with or without the ±1σ error band
- Several spectra: Pin current (P) keeps a spectrum on the plot while you choose another; Add spectra… (toolbar or Overlays section, or dropping several files) adds every spectrum in other files. Each has its own color and can be hidden or removed; Normalize divides each by its median and "Offset each by" shifts them apart. *Display as* shows them on one plot (Overlay), in panels one above the other (Stacked), or in a grid (Side by side); the panels share the wavelength axis, so zooming or panning one moves them all. Click a panel, or a name in the list, to make that spectrum the current one
- Save: the current spectrum (smoothed, if smoothing is on) as CSV or FITS, the plot as PNG, or copy the spectrum as CSV (Ctrl+C). FITS output is a 1-D image with a linear wavelength scale (and an ERROR extension) when the steps are even, otherwise a WAVELENGTH / FLUX / ERROR table, with the main header keywords carried over and a HISTORY line for any smoothing
- Long-slit extraction (Extraction section, Tools tab): click the frame to put the aperture on a spectrum, or use Brightest. The trace follows the spectrum along the slit (straight, or a polynomial of order 1–3 fitted to centroids in about 40 column bins, with outliers rejected); the aperture is set in rows below and above the trace, with fractional pixels at its edges. Sky is fitted column by column in bands on both sides (median with a 3σ clip, or a straight line across the slit) and subtracted. Sum or optimal extraction (Horne 1986: a smoothed spatial profile, variance weighting, and rejection of cosmic rays), with errors from the gain, read noise, and bias (GAIN, RDNOISE, BIASLEV keywords when present). The trace, aperture, and sky bands are drawn on the frame, and the subtracted sky can be shown as an overlay. Whole slit sums the slit with no sky, for arc lamps (chosen automatically when IMAGETYP is comp or arc)
- Wavelength calibration (Wavelength calibration section, Tools tab), for a spectrum with no wavelength scale: Find lines marks the emission lines (sub-pixel centers), Auto identify matches them to a line list (He, Ne, Ar, Hg, and night-sky lists in `js/linelists.js`) with no starting guess, and the fit (order 1–5, 3σ rejection) lists every line with its residual. Click a line in the plot to identify or correct it by hand; untick a line to leave it out. Use this solution applies it to every spectrum and frame of the same length without a wavelength scale, such as the science frame taken with the arc; Resample to even steps interpolates onto a linear grid so the result saves as a 1-D image. The sample arc calibrates to about 0.005 Å rms
- Frame calibration (Frame calibration section, Tools tab, for a 2-D frame): choose bias, dark and flat frames the size of the frame; several of a kind are combined into a master (Combine by: mean, median, sigma-clipped mean or median, winsorized sigma clipping, or generalized ESD, from Mira MX's `js/image-combine.js` and `js/rejection.js`), the darks less the bias, the flats less the bias and the dark and with their medians matched. The master dark is scaled to each frame's exposure (EXPTIME). The flat is normalized along the dispersion (each wavelength divided by a smooth fit to the flat's own spectrum along the lit part of the slit, as IRAF's `response`, so the lamp's colour stays out of the spectrum; unlit pixels are not corrected), or by its median. **Calibrate the frame** applies them before cosmic rays are removed and the spectrum is extracted, except to a frame whose header says it is calibrated (CALSTAT, ZEROCOR, FLATCOR…). **Save calibrated frame…** writes the frame with CALSTAT and HISTORY; **Save masters…** each master. **Combine frames…** combines frames chosen (calibrated first, scaled by exposure or median, and for the mean methods weighted by exposure or 1/σ² if asked, as in Mira MX) into a new frame with NCOMBINE and HISTORY (each frame with its weight), repaired by the pixel mask when that is on. Uncompressed FITS files are read a band of rows at a time straight from the disk (`js/combine-files.js`; the server answers byte ranges), so a long series of large frames need not fit in memory
- Cosmic rays (Cosmic rays section, Tools tab, for a 2-D frame): **Remove cosmic rays from the frame** cleans the frame with L.A.Cosmic (van Dokkum 2001, ported from Mira MX's `js/cosmic.js`) before the spectrum is extracted, so the extraction, the plot and everything after use the cleaned frame; the trace and the sky and arc lines, which the seeing spreads over several pixels, are left alone. Settings: Detection (σ, 4.5), Object contrast (2; about 5 for a trace or lines narrower than 2 pixels), Neighbors (0.3 × σ), Passes (4), and the gain and read noise (blank: from the header, else 1 and 5). **Circle what is removed** marks each cosmic ray on the frame; **Save cleaned frame…** writes it with its whole header and COSMPIX, COSMGRP, COSMSIG, COSMOBJ, COSMFRAC, COSMGAIN, COSMRDN and a HISTORY line, and **Save mask…** the pixels replaced (8-bit, EXTNAME MASK). Spectra added as overlays from 2-D files are cleaned too. **Method** Compare frames (Newberry 2012, from Mira MX's `compareCosmic`) compares the frame with two or more other exposures of the same target, each calibrated and repaired as the frame is: at each pixel a value well above the median of the others (Detection 4 σ, never less than the noise expected; Tolerance 0.2 of the signal for seeing changes; up to 3 Cycles) is replaced by that median scaled to its frame; the cleaned frame records COSMMETH and COSMNCMP
- Pixel mask (Pixel mask section, Tools tab, for a 2-D frame; Mira MX's `js/pixmask.js`): finds hot, cold and dead pixels and bad columns and rows in a flat (Off by 10 %) or a dark or bias (Detection 6 σ) chosen from a file, the master of Frame calibration, or the frame shown, with Grow and whole columns and rows; opens and saves masks as FITS images (nonzero = bad, or zero = bad) or IRAF fixpix defect lists (`x1 x2 y1 y2`), and keeps the mask between visits. **Repair the frame's bad pixels** repairs them after calibration and before cosmic rays (interpolated across the defect as IRAF's fixpix, median of the good neighbours, or blank), placing the mask through LTV1/LTV2; overlays, combined frames and compared exposures are repaired too, and the bad pixels can be drawn on the frame
- Frame arithmetic (Frame arithmetic section, Tools tab): a new frame from an expression such as `A - B`, `(A - B) / C`, `A / A.EXPTIME`, `median(A, B, C)` or `where(A > 60000, NaN, A)`, where A is the open frame (calibrated and cleaned when those are on) and B, C… frames added; the expression language is Mira MX's `js/image-math.js` (never passed to eval)
- Mouse modes (the **Mode** drop-down in the toolbar, or the Z, M, and R keys): **Zoom** (drag a box), **Measure lines** (drag across a line; also *Enable Line Measurements* in the Line measurement section), and **Mark regions** (drag across continuum, click a region to remove it; also *Enable Region Marking* in the Continuum section). Zoom turns both off, so the mouse only zooms and pans. Shift-drag or right-drag pans in every mode
- Continuum (Continuum section, Analyze tab): a polynomial (order 0–15) or a least-squares cubic spline (1–60 equal pieces), fitted with asymmetric σ clipping (by default 2σ below, 3σ above, so absorption lines drop out first), to the whole spectrum or only inside the regions you mark. Once fitted it is refitted whenever the spectrum changes (smoothing, a new aperture, another spectrum). Normalize divides the flux and errors by it; saved files then carry a HISTORY line saying so
- Line measurement (Line measurement section, Analyze tab): drag across a line in Measure mode. When continuum regions are marked, the line is measured between the regions on either side of it (a click between two regions measures the whole gap); *Clear Continuum Regions* measures without regard to them. Against the fitted continuum (or, with none, a straight line through the ends of the range) it gives the centroid, FWHM, integrated flux, and equivalent width measured directly, with errors from the error column when there is one, and a fitted profile chosen in *Fitting Model* (None, Gaussian, Lorentzian, Voigt, Pseudo-Voigt, Gauss-Hermite, or Double Gaussian; Levenberg–Marquardt, with errors from the covariance) drawn on the plot. Give a rest wavelength (a list of common lines is offered) for the velocity. The results go into a **Line measurements** card on the plot, like the Photometry card of Mira MX, with the fitted or the direct values and their units; click a row to zoom to the line; Copy CSV or Save CSV gives both sets for every line, and Close clears them
- Times and barycentric correction: the time of observation is read by Mira MX's `js/obs-time.js` (the FITS standard's DATE-AVG, MJD-AVG, DATE-BEG/END, DATE-OBS with TIME-OBS, MJD-OBS, then the common ones such as JD and ZTF's SHUTOPEN, with EXPTIME, EXPOSURE, XPOSURE or ITIME; TIMESYS TT converted), and the site's longitude sign is checked against the header's sidereal time, hour angle or altitude (`js/site-check.js`). The Spectrum section shows the mid-exposure time and the **barycentric correction** (`js/barycentric.js`: the Earth's orbital velocity from Mira MX's `js/planets.js`, with the Earth–Moon wobble, and the site's rotation when the header gives the site; about 0.02 km/s), with BJD_TDB in its tooltip. **Barycentric velocities** (Line measurement section) adds it to the velocities of the lines measured next (relativistically), and the CSV gets a barycorr_kms column; nothing is added when SPECSYS says the wavelengths are already barycentric or heliocentric
- Keyword plot (Overlays section, **Keyword plot…**): plots a header keyword (AIRMASS, CCD-TEMP…) across the spectra in the list, against their order, a date and time keyword or another keyword, with values worked out from each header (barycentric correction, BJD_TDB, mid-exposure time, airmass); hover for a spectrum's values, and Copy CSV (Mira MX's `js/keyword-plot.js`)
- Online data (**Online…** in the toolbar, or O), through the program's own server:
  - **Spectra**: search SDSS (DR17), MAST (Hubble, JWST, and IUE), and the ESO archive around an object name or position, then open a spectrum or add it as an overlay. An SDSS spectrum brings its redshift with it
  - **Redshift**: look the object up in SIMBAD (through the CDS Sesame resolver) and NED. The redshift chosen goes to the Line measurement section, where velocities are then measured relative to the object and **Mark lines** shows where common lines (or a NIST list) fall
  - **Lines**: laboratory wavelengths from the NIST Atomic Spectra Database for any spectra (He I; Ne I; O III…), kept to the strongest, to mark on the plot, add to the calibration line lists, or offer as rest wavelengths
  - **Standards**: flux tables of spectrophotometric standard stars from ESO (HST, white dwarf, CTIO, Oke, and X-shooter sets) and the STScI CALSPEC library, opened as spectra in erg cm⁻² s⁻¹ Å⁻¹
  - Names are looked up as in Mira MX: CDS Sesame first, and if it fails or hasn't answered within 6 s, its Harvard mirror, the STScI MAST resolver and NED at once, the first answer taken; the lookup gives up after 25 s with a message saying what to do. An archive's error page is shown by its title, a new search stops the one before, and a problem on this computer (the program not running, or an older copy that doesn't relay a service) is told apart from an archive that is down
- Sidebar in the layout of Mira MX, with tabs: **Data** (Data, Spectrum, Display, Overlays), **Tools** (Extraction, Wavelength calibration, Smoothing, Centroid: only the tools that are on, turned on with **Smooth**, **Calibrate**, and **Centroid** in the toolbar, unless *Show settings of tools that are off* is checked; each tool section starts with an *Enable …* checkbox tied to its button), **Analyze** (Continuum, Line measurement), and **Settings** (Cursor, Settings). Click a section's title to fold it
- Cursor readout: a card on the plot with the wavelength, flux (± error), and pixel under the cursor (**Cursor** in the toolbar, or X); the cursor color is chosen in the Settings tab (C steps through the colors)
- Settings: remembered in the browser, and saved to a file, copied, restored, or reset in the Settings tab (`js/settings.js` lists them all). The Settings tab also shows the license and the privacy notice. **Test connections…** (Settings tab, from Mira MX) has the program try each online service, timing the name lookup, the connection (IPv4 and IPv6) and a small request, to tell a problem with this computer or its network from a service that is down; Copy results gives the report as text
- Help: **Help** in the toolbar opens the User's Guide website (`guide/`) in its own browser tab, and the **?** on each sidebar section, the Online data window, and the header window opens it at the section that explains it (`guide/sections.json`)
- Header window with the header tools of Mira MX: *Filter keywords*, *Check keywords* (each keyword's source and any FITS format problems), *Copy*, and *Save as text...*; and the header commands: **Add…**, **Edit…** (or double-click a card), **Delete** and **Copy line**, with the FITS card rules checked and the storage keywords (SIMPLE, BITPIX, NAXISn, BSCALE, BZERO, BLANK, tile-compression keywords) protected; **Undo** and **Redo** (Ctrl+Z, Ctrl+Y) for every change; **Copy to others…** makes the change just made (or the line selected) in the same HDU of the other open files, after a table of what each will get; **Degree keywords…** (OBSGEO-B/L/H from SITELAT/SITELONG, RA_PNT/DEC_PNT from OBJCTRA/OBJCTDEC); **Compare** with another HDU's header in this file or another open file; ‹ › steps through the file's HDUs. Changes apply at once: the file's spectra are read again with the new keywords (a wavelength scale typed in, DISPAXIS, BUNIT, OBJECT…). The file on disk changes only with **Save** (`js/header-window.js`, `js/header-tools.js`, `js/header-history.js`)
- Save with changed headers: the Header window's **Save** (or Save › Save, Ctrl+S, when only headers changed) writes the whole file back with every HDU's data copied byte for byte and only the edited headers rewritten (DATE updated, CHECKSUM/DATASUM dropped, a HISTORY line added); a `.fits.gz` file is gzipped again; after Copy to others it reads **Save all n**. It writes the file back when the browser or the program allows it (opened with Open… in Chrome or Edge, dragged in, or opened through the computer's own Open dialog), else saves a new file. **Save › File as FITS…** (Ctrl+Shift+S) always saves a new file; for a 2-D frame or other image its window can save the image shown on its own instead (the stored bytes copied exactly, one plane or all of a cube), cropped to columns and rows typed or to the part shown or the aperture and sky, with CRPIX and LTV moved (Mira MX's `saveImage`). Unsaved header changes are asked about before a file is closed or the page is left (`js/fits-save.js`)
- Open… through the computer's own file dialog when Mira MX Spec runs from its server (Windows: PowerShell's Open dialog; macOS: AppleScript; Linux: zenity or kdialog): several files can be chosen (the first is opened, the others added as overlays), the program knows each file's path, so Save writes it back in place (`POST /local-save`, only for files it opened), and the **▾** beside Open… lists the recent files (up to 10, newest first; ✕ takes one off, Clear the list) (`js/local-files.js`, `js/recent-files.js`). Elsewhere Open… uses the browser's picker as before
- Opening and saving files as in Mira MX: Open…, the file box and dropping take several files at once (the first opens, the others go in the Spectra list); besides FITS (also `.gz`, `.fz` and `.bz2`), TIFF, PNG, XISF and camera raw images are turned into FITS as they open (`js/io.js`, `js/tiff.js`, `js/png.js`, `js/xisf.js`, `js/raw.js`, `js/bunzip2.js`); a converted or `.bz2` file is saved as a new FITS file. A **Mira File List** (`.axf`, made here or in Mira MX) opens every file it names by path, through the program's server (`js/filelist.js`). **New file list…** (DATA section, when the program runs from its server) browses your folders (`/local-folder`, read only, and the computer's own folder dialog at `/local-pick-folder`), picks files, and saves the list or opens its files at once (`js/list-maker.js`). The toolbar's **Save** is a split button: Save does Save › Save (Ctrl+S), and when a file can't be written back (a cube, a converted file, a browser that can't) it saves the spectrum as a new FITS file and says why; **▾** opens the menu. **Save all to…** saves every spectrum in the Spectra list, or only those with unsaved changes, as new FITS or CSV files in a folder you choose (Chrome and Edge; else the downloads folder), with text added to each name and an optional subfolder
- Movable windows and a light theme (from Mira MX): drag any window by its title bar to see the plot behind it, and double-click the title bar to center it again; the Table and Airmass planner windows float, so the plot and sidebar stay usable while they are open (`js/dialog-move.js`). **Settings › Theme**: Dark (the default), Light, or as the computer is set; in Light the spectra are drawn in darker shades of their colors so they read on white
- Which tool a click goes to (from Mira MX): the crosshair carries a small letter for the tool that takes clicks, and the same letter shows on its toolbar button: **M** Lines and **R** Continuum on the plot, **W** Calibrate while it identifies arc lines by clicking, and **A** Extract on the frame (`plotClickTool`, `frameClickTool` and `updateToolCursor` in `js/app.js`; the badge in `js/cursor.js`)
- Zoom from the axes (from Mira MX): drag along the wavelength numbers under the plot to zoom the wavelength only, or along the flux numbers to its left to zoom the flux only; the mouse wheel over an axis's numbers zooms that axis about the pointer (`js/plot.js`)
- FRAME DISPLAY for 2-D frames (from Mira MX): **Scale limits** (Zscale, min to max, or 99.5 % to 90 % of the values), **Stretch** (linear, square root, log, asinh, squared, sinh), **Color map** and **Invert**; a **Slit profile** of the values across the slit at the column under the mouse, with the extraction aperture and sky bands marked; and **Rotate and mirror** (180°, mirror left to right or top to bottom, and Reset back to the orientation as opened), which moves the pixels as stored and moves the wavelength keywords (CTYPEn, CRVALn, CDELTn, CRPIXn, CUNITn) and DISPAXIS with them, so the spectrum keeps its wavelengths; the file is not saved until Save (`js/frame-reorient.js`, `js/reorient.js`, `js/frame-tools.js`)
- Online data › **Solar system** (from Mira MX's JPL Horizons tool): where an asteroid, comet or planet was at the middle of the exposure (from the header's time and exposure, at the observatory code typed or the header's site), with its distance and speed from the Sun (r, ṙ) and from you (Δ, Δ̇), magnitude, phase angle and elongation; **Use as redshift** puts the shift of the sunlight it reflects, (1 + ṙ/c)(1 + Δ̇/c) − 1, into LINE MEASUREMENT so the solar lines are marked where they fall; Save CSV (`js/horizons.js`, `js/solar-pane.js`; the server relays `ssd.jpl.nasa.gov`)
- **Offline answers** (Settings; after Mira MX's offline catalogs): what the online tools fetch is kept in the browser (IndexedDB, up to 300 MB, the answers used longest ago going first). Line lists, standard-star tables and archive spectra files don't change, so they come from the kept answers first, at once and without the internet; name and redshift lookups, archive searches and Horizons positions are asked online first, and the kept answer stands in only when the service can't be reached (the tool says so). **Save…** and **Restore…** carry the kept answers to another computer, such as one at a dark site (`js/answer-cache.js`, used by `fetchRemote` in `js/remote.js`)
- **Batch processing** and **Scripting** (two sections on the Process tab, as in Mira MX): the Batch window runs a list of steps on every file of a folder (or the spectra shown): Calibrate with master bias, dark and flat frames, Remove cosmic rays (L.A.Cosmic), Extract the spectrum (traced, sky subtracted, sum or optimal; the whole slit for arcs), Wavelength calibration (the solution in the file's header or in an arc saved with its calibration, along the slit for long-slit solutions), Barycentric correction (SPECSYS, BARYCORR, BJD_TDB), To the rest frame, Wavelength range, Smooth, Normalize by the continuum, Scale the flux, Header keyword, Shift the time, and the measurements Statistics and S/N, Measure a line (with velocity) and Barycentric correction, written as CSV tables; Save writes FITS (image or binary table) or CSV into a folder whose name begins with Batch, never replacing a file, with a log. Batches are saved and opened as `.mirabatch` files (a Mira MX batch opens with the steps Spec shares), and **Make a script** turns one into JavaScript. The Script window runs JavaScript in a Web Worker of its own with a `mira` object: `files`, `read`, `run` (any step), `measure`, `save`, `writeTable`, `spectra`, `spectrum`, `add`, `stats`, `line`, `bary`, `newSpectrum`, `copy`, `at`, `progress`; with examples, syntax colors, and error lines marked (`js/batch.js`, `js/batch-panel.js`, `js/script-panel.js`, `js/script-highlight.js`; the server makes the files at POST `/local-create`)
- IFU cubes (an image with a spectral CTYPE3, or 20 or more planes and no DISPAXIS): the **IFU CUBE** section shows the cube's image, the mean of every plane (white light) or of the planes in the plot's view (zoom to a line for a map of it), with the aperture marked; click a spaxel (or move with the arrow keys) for the spectrum of the spaxels within the **Aperture radius**, summed or averaged (**Combine by**), with wavelengths from the third axis. **Image** also shows moment maps of the planes in view (0: the line's flux, 1: its mean wavelength, 2: its width), with the continuum subtracted (a line through the end planes) and values below **Clip (σ)** × the noise left out; **Save moment maps…** writes the three as FITS images. It starts on the brightest spaxel (after a 3 × 3 median, so a hot spaxel doesn't win). Pin (P) keeps one spaxel's spectrum to compare with another (`js/ifu.js`; `js/cube.js` shared with Mira MX)
- Other programs (SAMP): the **OTHER PROGRAMS (SAMP)** section (#sampPanel, Data tab, below PRINT AND EXPORT, as in Mira MX, where it replaced the window in November 2026; usable with nothing open) connects to a SAMP hub (TOPCAT, Aladin Desktop, SPLAT, or DS9 run one) through the Web Profile, lists the programs on it, and sends the spectrum as shown, as a spectrum (`spectrum.load.ssa-generic`, for SPLAT and Aladin) or as a table of wavelength, flux and error (`table.load.fits`, for TOPCAT), **The table** (#spTable: the table shown in the Table window as a FITS file of its own with the rows its filter keeps, in the order shown, or every row sorted; `tableFitsFile` in `js/fits-table.js`, copied from Mira MX: its header with NAXIS2 and PCOUNT set and THEAP dropped, a binary table's heap copied whole), and the object's position from the header (`coord.pointAt.sky`). What the section says goes to the status bar too while it is out of sight. Try it without Java with the stand-in hub `node tools/guide/samp-test-hub.mjs`; the guide's Appendix C installs TOPCAT and Aladin Desktop. It opens what other programs send: spectra, FITS files, and VOTable spectra (found by UCD or name, converted to a FITS table). The files sent are served by the program's server at `/samp/<id>/<name>` (`POST /samp-share`, from the program's own pages only) (`js/samp-spec.js`; `js/samp.js` shared with Mira MX)
- Airmass planner (the **AIRMASS PLANNER** section on the Process tab, from Mira MX): up to 8 targets (a name, looked up like Online's names, or coordinates; the shown spectrum's object from its header), a site (a list of observatories, typed, or the spectrum's header) and a night, drawn as airmass against local time with daylight and twilight shaded and the Moon; for each target when it crosses the meridian, its best airmass, and when it is below the Airmass limit in a dark sky; and a table (hour angle, altitude, azimuth, airmass, Sun and Moon) to copy or save as CSV (`js/planner.js`, `js/planner-panel.js`)
- Table window (**Table** in the toolbar, or **T**): any TABLE or BINTABLE HDU of the open file in Mira MX's table view: a scrolling grid with click-to-sort, a row filter (`energy > 500 and ccd_id == 7`), the columns shown, Copy and Save CSV…, the values of an array cell; Plot draws one column against another, or an array column's values in one row against its wavelengths (from the column's own keywords, a start and a step such as IUE's WAVELENGTH and DELTAW, or another array), leaving out points flagged by a QUALITY or DQ array, as a Line, Step line, Filled step or Dots (of a shape and size you choose); **Print…** (or Ctrl+P in the window) prints the plot, or the grid's rows as shown, asking first when a grid would run past about 50 pages. **Open as spectrum** makes a spectrum of Plot's Y against its X, with an error column if chosen, and adds it to the Spectrum list: for tables whose columns Mira MX Spec doesn't recognize, or another pair of columns (`js/table-view.js`, `js/table-expr.js`, `js/plot-zoom.js`, `js/plot-styles.js`, shared with Mira MX; `tableSource` in `js/spectrum.js`). Array spectra without a wavelength array now get their wavelengths from a start and a step, or the column's keywords, when the file is opened
- Centroid tool (**E**; **L** holds it): the center of the line nearest the cursor, by weighted moments or a Gaussian fit, with its pixel, FWHM, peak or depth, and S/N; the search window is automatic (about 4 × FWHM) or fixed, and lines are detected at 3–5σ on a lightly smoothed copy

## Running it

**The easy way:** double-click `Start Mira MX Spec.bat` (Windows) or `Start Mira MX Spec.command` (macOS; on Linux run it from a terminal). It starts the server in a minimized window, on port 8652 or 8654, and opens the program in your browser. The server stops by itself 15 seconds after the last Mira MX Spec page is closed; `Stop Mira MX Spec.bat` / `.command` stops it at once. Every page keeps a connection to `/alive` so the server knows when the last one is closed (`node server.js --exit-when-closed`).

**From a terminal:** ES modules can't be loaded from `file://`, so serve the folder over HTTP.
A zero-dependency server is included (requires [Node.js](https://nodejs.org) 18 or later):

```
npm start
```

Then browse to <http://localhost:8652>. If port 8652 is taken, the server uses 8654 instead and says so. To choose a port yourself, give it as a number: `node server.js 8656`.

The ports stay clear of Mira MX (8642, with 8644 as its backup), so both programs can run at once, and of 8080 and 8000, which other programs usually take.

Any other static web server can serve the files too, but the Online data tools need this one: archives don't accept requests from web pages, so the page asks the server to relay them (`/proxy?url=…`). Only HTTPS addresses at the archives the tools use are relayed (`ALLOWED_HOSTS` in `server.js`); add more with the `MX_SPEC_PROXY_HOSTS` environment variable (comma-separated; the older name `FITS_SPEC_PROXY_HOSTS` still works).

Tip: `http://localhost:8652/?file=samples/longslit-raw.fits` loads a file at start-up.

### Visual Studio 2022

1. **File › Open › Folder…** and choose this folder.
2. Open a terminal (**View › Terminal**) and run `npm start`.
3. Browse to <http://localhost:8652>. Debug with the browser's developer tools (F12), or attach Visual Studio to Edge/Chrome via **Debug › Attach to Process**.

IntelliSense picks up the JSDoc types in the source through `jsconfig.json`.

### Visual Studio Code

Rename `vscode-config` to `.vscode` (as in Mira MX), open the folder and press **F5**. The launch configurations start the local server and open the app in Edge or Chrome with the debugger attached. *Run unit tests* runs the test suite under the debugger.

## Tests

```
npm test
```

runs `tests/spectrum.test.mjs`, `tests/online.test.mjs`, `tests/settings.test.mjs`, `tests/header.test.mjs`, `tests/local-files.test.mjs`, `tests/cosmic.test.mjs`, `tests/frames.test.mjs`, `tests/time.test.mjs`, `tests/table.test.mjs`, `tests/ifu.test.mjs`, `tests/samp.test.mjs`, `tests/planner.test.mjs`, `tests/fileio.test.mjs`, `tests/windows.test.mjs`, `tests/frame2d.test.mjs`, `tests/horizons.test.mjs`, `tests/answer-cache.test.mjs`, `tests/batch.test.mjs`, `tests/program.test.mjs` (licenses, the packaged program's helpers and the build's server bundle), and `tests/pixmask.test.mjs` with Node's built-in test runner. The spectrum tests build small FITS files in memory and also check every file in `samples/`. The online tests read saved answers from the services (`tests/fixtures/`), so they need no network.

To check that every online service still answers (this one needs the internet):

```
node tools/check_online.mjs
```

## Sample files

`npm run samples` (`tools/make_samples.mjs`) makes these synthetic files in `samples/`, the same bytes every time. The **Sample** menu in the toolbar opens each of them:

| File | What it is |
| --- | --- |
| `spectrum-linear.fits` | 1-D image, linear wavelength: an A-type star with Balmer lines |
| `spectrum-loglinear.fits` | 1-D image, log-linear (IRAF DC-FLAG = 1): an emission-line galaxy at z = 0.02 |
| `spectrum-table.fits` | Table with WAVELENGTH, FLUX, ERROR, uneven sampling: a quasar at z = 2 |
| `spectrum-segments.fits` | Table, one row per detector segment, array columns |
| `spectrum-bands.fits` | Equispec bands: spectrum, raw, background, sigma |
| `longslit-raw.fits` | Raw long-slit frame, no wavelength solution: a star, a faint galaxy, and night-sky lines |
| `arc-raw.fits` | He-Ne-Hg arc frame with the same dispersion, for wavelength calibration |
| `arc-raw-2.fits` | The same arc 67 minutes later, after 1 pixel of flexure, for interpolating between arcs |
| `arc-raw-3.fits` | The same arc 2 h 10 min after the first, after 1.58 pixels of flexure, for a trend of order 2 |

The two 2-D frames share the dispersion λ(x) = 4500 + 2.2 x + 1.5×10⁻⁵ x² Å (x = 0-based column), written in their HISTORY cards so a calibration can be checked against it.

## Code layout

| File | Purpose |
| --- | --- |
| `index.html`, `css/spec.css` | Page and the styles added for spectra |
| `css/style.css` | Shared with Mira MX (copied) |
| `js/app.js` | Wiring: opening files, choosing a spectrum, sidebar sections, cursor, settings, header window |
| `js/spectrum.js` | Finding and reading spectra and 2-D frames; wavelength scales (no DOM, tested) |
| `js/plot.js` | Spectrum plot on a canvas: layers, zoom, pan, cursor |
| `js/smooth.js` | Boxcar, Gaussian, Savitzky–Golay and median smoothing (no DOM, tested) |
| `js/export.js` | CSV and FITS output for a spectrum (no DOM, tested) |
| `js/extract.js` | Tracing, sky subtraction, and sum and optimal extraction (no DOM, tested) |
| `js/wavecal.js` | Finding and identifying arc lines, dispersion fit, resampling (no DOM, tested) |
| `js/linelists.js` | Arc-lamp and night-sky line lists |
| `js/online.js` | The Online data window |
| `js/centroid.js` | Centroid of the line near the cursor (no DOM, tested) |
| `js/header-window.js` | The header window: filter, check keywords, copy, save as text |
| `js/keyword-check.js` | Keyword sources and FITS card checks, shared with Mira MX |
| `js/profiles.js` | Line profile models (Gaussian, Lorentzian, Voigt, Pseudo-Voigt, Gauss-Hermite, Double Gaussian) and their fitting (no DOM, tested) |
| `js/sidebar.js` | Sidebar tabs, folding sections, and showing only the tools that are on |
| `js/settings.js` | Every setting, its default and allowed values; settings files (no DOM, tested) |
| `js/cursor.js` | The colored crosshair cursor, shared with Mira MX (copied) |
| `js/help.js` | The Help button and the ? links into the User's Guide |
| `js/legal.js` | The license and privacy notice shown in the Settings tab (copied from `PRIVATE/`) |
| `guide/` | The User's Guide website, built from the same text as the Word guide |
| `js/remote.js` | Online services: SDSS, MAST, ESO, SIMBAD (Sesame), NED, NIST, and standard stars; URL builders and parsers (no DOM, tested) |
| `js/votable.js`, `js/coords.js` | VOTable reader and coordinate parsing, shared with Mira MX (copied) |
| `tools/check_online.mjs` | Checks every online service through the server's relay |
| `js/planner.js`, `js/planner-panel.js` | The Airmass planner: the sums (no DOM, tested) and its window (copied from Mira MX, with Airmass written as one word) |
| `js/samp-spec.js`, `js/samp.js` | The OTHER PROGRAMS (SAMP) section, VOTable spectra; the SAMP Web Profile client (samp.js copied from Mira MX, the same bytes) |
| `js/ifu.js`, `js/cube.js` | IFU cubes: recognizing them, their image, the brightest spaxel, aperture spectra (no DOM, tested; cube.js copied from Mira MX) |
| `js/combine-files.js` | Combining frames a band of rows at a time from files on disk: scaling, weights, calibration and rejection (no DOM, tested) |
| `js/table-view.js`, `js/table-expr.js`, `js/plot-zoom.js`, `js/plot-styles.js` | The Table window's grid, filter, plot and plot styles (Line, Step line, Filled step, Dots), and printing (from Mira MX; `printInfo` returns Mira MX Spec's print sheet model, `js/print.js`) |
| `license.mjs`, `license.html` | Licenses for the packaged program, and the page shown without one |
| `js/net-test.js` | Test connections: the services to try and the report |
| `tools/build-executables.mjs`, `build-installer.mjs`, `protect*.mjs`, `sign-file.mjs`, `installer/` | Building, protecting and signing the programs and the Windows installer |
| `js/polyfit.js` | Polynomial least squares with sigma rejection (no DOM, tested) |
| `js/batch.js`, `js/batch-panel.js`, `js/script-panel.js`, `js/script-highlight.js` | Batch processing: items, the steps, pipelines and their files (no DOM, tested); the Batch window; the Script window and its sandboxed worker (from Mira MX) |
| `js/measure.js` | Continuum fitting (polynomial, spline), line measurement and Gaussian fitting, measurements as CSV (no DOM, tested) |
| `js/frame-view.js` | 2-D frame display with the rows being summed |
| `js/fits-hdu-writer.js` | Writes multi-HDU FITS files: images and binary tables |
| `js/fits-parser.js`, `fits-compressed.js`, `fits-table.js`, `fits-writer.js`, `inflate.js`, `io.js`, `wcs.js`, `stats.js`, `colormaps.js`, `stretch.js` | Shared with Mira MX (copied unchanged) |

The shared files are copies. If you fix something in one of them, copy it to the other project too. Moving them into a shared folder that both apps use is a good job for the packaging step.

## Licensing and the packaged program

Customers get Mira MX Spec as one program per platform, built and licensed the same way as Mira MX (see Mira MX's README for the details of each step; the tools here are copies adapted to Spec).

**Licenses** (`license.mjs`, `license.html`). The packaged program runs only with a license for the computer it is on; run from source (`npm start`) no license is needed, unless `MIRA_LICENSE=required` is set. A license is a `.mira-license` file signed with the same Mirametrics key as Mira MX licenses, but it names the product `Mira MX Spec`, so a Mira MX license does not run Spec and a Spec license does not run Mira MX. The computer code (`MIRA-XXXX-XXXX-XXXX-XXXX`) is the same as Mira MX's on the same computer. The license is installed in `%APPDATA%\Mira MX Spec`, `~/Library/Application Support/Mira MX Spec` or `~/.config/mira-mx-spec`. Without a usable license every page is the license page (computer code, license length, Email request… / Copy request, Install license file…), and the app's files, the relay and the local-file routes are refused; the User's Guide can still be read. With one, Settings shows "Licensed to … until …" with **Install license…** for renewals, and from 30 days before the end a reminder in the status bar. `MIRAMETRICS_EMAIL` and `STORE_URL` in `license.html` must be set before shipping.

**Making a license** (`PRIVATE/licensing/`, Mirametrics only, never shipped): `node make-license.mjs --name "Name" --machine MIRA-… [--email …] [--days 365 | --expires YYYY-MM-DD]`, and `--check file` to check one. The private key is never kept in this project: copy `mira-license-private.pem` from Mira MX's `PRIVATE/licensing` folder into this one (it is in `.gitignore`), or give `--key "path"`.

**Building** (on a computer with internet access):

```
npm run build                              (all platforms; or node tools/build-executables.mjs win, mac-arm64, mac-x64, linux)
node tools/build-executables.mjs win --demo        (a demo that runs to a fixed date: --demo-days=N, --demo-expires=YYYY-MM-DD)
node tools/build-executables.mjs win --readable    (without the release protection)
npm run installer                          (Windows: the signed installer, Mira MX Spec Setup <version>.exe)
npm run protect                            (protect and check the scripts without building)
```

The build joins `server.js` and `license.mjs` into one script, builds it and every app file (with the User's Guide) into the Node.js 22 runtime, and writes `Mira MX Spec.exe`, the macOS apps and the Linux program with the samples to `dist/`. The program starts the server on port 8652 (8654 if taken), opens Mira MX Spec in the browser and stops when the last page closes; it has no window of its own, so problems appear in a message box and what it prints goes to `mira-spec.log` in the license folder. The installer (`tools/installer/Mira MX Spec.iss`, Inno Setup 6) has its own `AppId`s, so it installs beside Mira MX; the full version's must never change. Signing uses `tools/sign-file.mjs` and `tools/signing/metadata.json`, as for Mira MX. The icons in `tools/installer/` are still Mira MX's.

**Release protection** (`tools/protect.mjs`, checked by `tools/protect-check.mjs` and `tools/protect-bench.mjs`): the scripts are minified and obfuscated, the interface strongly and the number crunching lightly. On 29 November 2026 all 121 tests passed on the protected code, every answer of the timing jobs (reading, extraction, cosmic rays, combining, wavelength calibration) was identical, and every job was within about 4% of the readable code's time in repeated runs.

## License

Proprietary. All rights reserved. (`package.json` says `UNLICENSED`, npm's term for "not open source".)
