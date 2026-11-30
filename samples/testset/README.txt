Mira MX Spec long-slit test set (synthetic; made by tools/make_testset.mjs)

12 frames of 1600 x 160 pixels, dispersion along rows (DISPAXIS = 1), in time order in truth.csv:
  arc-01 ... arc-06   He-Ne-Ar-Hg arc lamp, 10 s, airmass 1.08, 1.314, 1.426, 1.55, 1.582, 1.84
  star-01 ... star-06 a G2 V star, 300 s, airmass 1.05, 1.242, 1.297, 1.666, 1.761, 2
The star sets from near the zenith (latitude 32, declination +30), so airmass rises with time.

Wavelength at 0-based column x and row y, at airmass X:
  lambda = 3900 + 3.4 u + 1.5e-4 u^2 + D(X) Angstrom,  u = x - 0.012 (y - 80) - 5e-5 (y - 80)^2
  (3900 to 9720 A, about 3.4 to 3.9 A per pixel; the lines tilt and curve along the slit)
The drift D is the same for every wavelength and grows smoothly with airmass:
  D(X) = 4 (1 - exp(-1.8 u)) / (1 - exp(-1.8)),  u = (X - 1.08) / 0.76
  0 A at airmass 1.08, 4 A at 1.84; star-01 (1.05) and star-06 (2.00) lie beyond the arcs.

Arcs: He I, Ne I, Ar I and Hg I lines of the "He + Ne + Ar + Hg" list, the same pattern in every arc.
Star: a 5778 K continuum with Ca II H and K, the Balmer lines, the G band, Mg b, Na D, the Ca II triplet
and about 160 weaker metal lines; atmospheric extinction and telluric bands (O2 B and A, H2O) that deepen
with airmass; the trace tilts and curves a little and moves along the slit with airmass; seeing worsens
with airmass. Sky: a continuum that fills the slit, and emission lines (Hg street lights 4047, 4358, 5461;
[O I] 5577, 6300, 6364; Na D; OH bands in the red) that brighten with airmass.
Noise: Poisson and 5 e- read noise, gain 1, bias 1000 ADU.

The sky lines are at known wavelengths, so they check the calibration of each star frame.
