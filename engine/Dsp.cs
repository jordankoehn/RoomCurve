// RoomCurve - blocchi di elaborazione: biquad, ritardo, FIR a blocchi (FFT), compressore/limitatore, grafo completo.
// Tutti i calcoli in double; i coefficienti dei filtri arrivano già calcolati dall'interfaccia (stesse formule di Web Audio).
namespace RoomCurve;

public sealed class Biquad
{
    double b0, b1, b2, a1, a2, z1, z2;
    public Biquad(double[] c) { b0 = c[0]; b1 = c[1]; b2 = c[2]; a1 = c[4]; a2 = c[5]; }
    public void Set(double[] c) { b0 = c[0]; b1 = c[1]; b2 = c[2]; a1 = c[4]; a2 = c[5]; }
    public void Process(double[] x, int n)
    {
        double s1 = z1, s2 = z2;
        for (int i = 0; i < n; i++)
        {
            double v = x[i];
            double y = b0 * v + s1;
            s1 = b1 * v - a1 * y + s2;
            s2 = b2 * v - a2 * y;
            x[i] = y;
        }
        // evita numeri denormali (rallentano molto la CPU) quando arriva silenzio
        if (Math.Abs(s1) < 1e-25) s1 = 0;
        if (Math.Abs(s2) < 1e-25) s2 = 0;
        z1 = s1; z2 = s2;
    }
}

public sealed class Chain
{
    public readonly List<Biquad> Items = new();
    public static Chain From(double[][] coefs)
    {
        var c = new Chain();
        if (coefs != null) foreach (var q in coefs) if (q != null && q.Length >= 6) c.Items.Add(new Biquad(q));
        return c;
    }
    public void Process(double[] x, int n) { foreach (var b in Items) b.Process(x, n); }
}

// Ritardo audio generale (sincronia labiale): tutti i canali insieme e prima della correzione, così volume e muto restano immediati.
// Vive nel motore e non nel grafo: cambiando banco o toni non si svuota. A zero l'audio passa com'è, campione per campione.
public sealed class LipDelay
{
    public const double MaxMs = 500; const int X = 2048;   // dissolvenza di ~43 ms quando il valore cambia: niente scatti
    const int In = 480;   // i primi campioni dopo l'accensione salgono in 10 ms
    readonly double[][] buf; readonly int mask; int w, cur, next, want, x = X; long tot;
    public LipDelay(int chans, double fs) { int p = 1, m = (int)(MaxMs * fs / 1000) + 2; while (p < m) p <<= 1; mask = p - 1; buf = Enumerable.Range(0, chans).Select(_ => new double[p]).ToArray(); }
    bool Idle => x >= X && cur == 0 && want == 0;
    public void Set(int samples) { samples = Math.Clamp(samples, 0, mask); if (Idle && samples > 0) { foreach (var b in buf) Array.Clear(b); w = 0; tot = 0; } want = samples; }
    double Up(int lag) { long a = tot - lag; return lag == 0 || a >= In ? 1 : a <= 0 ? 0 : a / (double)In; }
    public void Process(double[][] s, int n)
    {
        if (Idle) return;
        for (int i = 0; i < n; i++)
        {
            if (x >= X && want != cur) { next = want; x = 0; }
            bool f = x < X; double t = f ? (x + 1.0) / X : 0, ga = Up(cur), gb = f ? Up(next) : 0;
            for (int k = 0; k < buf.Length; k++)
            {
                var b = buf[k]; b[w] = s[k][i]; double a = b[(w - cur) & mask] * ga;
                s[k][i] = f ? a * (1 - t) + b[(w - next) & mask] * gb * t : a;
            }
            w = (w + 1) & mask; tot++; if (f && ++x >= X) cur = next;
        }
    }
    // autoverifica (RoomCurveEngine.exe --test-upmix)
    public static bool SelfTest(Action<string> say)
    {
        bool ok = true; const int B = 256, C = 8; const double fs = 48000; void Check(bool c, string m) { say((c ? "ok  " : "NO  ") + m); if (!c) ok = false; }
        var l = new LipDelay(C, fs); var rnd = new Random(3); var inn = new List<double>[C]; var o = new List<double>[C]; for (int k = 0; k < C; k++) { inn[k] = new(); o[k] = new(); }
        void Go(int blocks, Func<int, int, double> gen) { for (int q = 0; q < blocks; q++) { var s = new double[C][]; int p0 = inn[0].Count; for (int k = 0; k < C; k++) { s[k] = new double[B]; for (int i = 0; i < B; i++) s[k][i] = gen(k, p0 + i); inn[k].AddRange(s[k]); } l.Process(s, B); for (int k = 0; k < C; k++) o[k].AddRange(s[k]); } }
        bool Same(int from, int to, int lag) { for (int k = 0; k < C; k++) for (int i = from; i < to; i++) if (o[k][i] != (i - lag >= 0 ? inn[k][i - lag] : 0)) return false; return true; }
        double Noise(int k, int i) => rnd.NextDouble() - 0.5;
        l.Set(0); Go(20, Noise); Check(Same(0, 20 * B, 0), "ritardo audio a zero: i campioni escono uguali, bit per bit");
        l.Set(4800); Go(80, Noise); Check(Same(20 * B + 4800 + X, 100 * B, 4800), "ritardo audio 100 ms: tutti gli 8 canali in ritardo di 4800 campioni esatti, insieme");
        l.Set(12000); Go(30, Noise); l.Set(960); Go(90, Noise); Check(Same(220 * B - 30 * B, 220 * B, 960), "ritardo audio cambiato due volte di fila: arriva all'ultimo valore");
        l.Set(0); Go(40, Noise); Check(Same(230 * B, 260 * B, 0), "tornato a zero: di nuovo uguale, bit per bit");
        double Sine(int k, int i) => 0.5 * Math.Sin(2 * Math.PI * 100 * i / fs); Go(80, Sine); int z = o[0].Count; l.Set(7000); Go(80, Sine); l.Set(300); Go(80, Sine);
        double step = 0; for (int i = z; i < o[0].Count; i++) step = Math.Max(step, Math.Abs(o[0][i] - o[0][i - 1])); Check(step < 0.5 * 2 * Math.PI * 100 / fs * 1.2, $"cambiando il ritardo mentre suona non ci sono scatti (salto massimo {step:0.0000})");
        l.Set(999999); Go(2, Sine); Check(l.want <= l.mask, "ritardo fuori misura: si ferma al massimo");
        return ok;
    }
}

public sealed class DelayLine
{
    double[] buf = new double[1]; int w; int delay;
    public void SetDelay(int samples)
    {
        samples = Math.Clamp(samples, 0, 48000 * 2);
        if (samples + 1 > buf.Length) { var nb = new double[NextPow2(samples + 4096)]; buf = nb; w = 0; }
        delay = samples;
    }
    public void Process(double[] x, int n)
    {
        if (delay == 0) return;
        int mask = buf.Length - 1;
        for (int i = 0; i < n; i++)
        {
            buf[w] = x[i];
            x[i] = buf[(w - delay) & mask];
            w = (w + 1) & mask;
        }
    }
    static int NextPow2(int v) { int p = 1; while (p < v) p <<= 1; return p; }
}

// FFT complessa radice-2, in place
public sealed class Fft
{
    readonly int n; readonly double[] cos, sin; readonly int[] rev;
    public Fft(int size)
    {
        n = size; cos = new double[n / 2]; sin = new double[n / 2]; rev = new int[n];
        for (int i = 0; i < n / 2; i++) { cos[i] = Math.Cos(2 * Math.PI * i / n); sin[i] = -Math.Sin(2 * Math.PI * i / n); }
        int bits = (int)Math.Log2(n);
        for (int i = 0; i < n; i++) { int r = 0; for (int b = 0; b < bits; b++) if ((i & (1 << b)) != 0) r |= 1 << (bits - 1 - b); rev[i] = r; }
    }
    public void Run(double[] re, double[] im, bool inverse)
    {
        for (int i = 0; i < n; i++) { int j = rev[i]; if (j > i) { (re[i], re[j]) = (re[j], re[i]); (im[i], im[j]) = (im[j], im[i]); } }
        for (int len = 2; len <= n; len <<= 1)
        {
            int half = len >> 1, step = n / len;
            for (int i = 0; i < n; i += len)
                for (int k = 0; k < half; k++)
                {
                    double wr = cos[k * step], wi = inverse ? -sin[k * step] : sin[k * step];
                    int a = i + k, b = a + half;
                    double tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
                    re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
                }
        }
        if (inverse) { double s = 1.0 / n; for (int i = 0; i < n; i++) { re[i] *= s; im[i] *= s; } }
    }
}

// Convoluzione FIR a partizioni uniformi (overlap-save): latenza = un blocco, costo basso anche con 8192 coefficienti
public sealed class PartConvolver
{
    readonly int B, N, P; readonly Fft fft;
    readonly double[][] hRe, hIm;          // spettri delle partizioni del filtro
    readonly double[][] xRe, xIm;          // spettri degli ultimi P blocchi di ingresso (buffer circolare)
    readonly double[] inBuf, accRe, accIm, tRe, tIm;
    int head;
    public PartConvolver(float[] h, int block)
    {
        B = block; N = 2 * B; fft = new Fft(N);
        P = Math.Max(1, (h.Length + B - 1) / B);
        hRe = new double[P][]; hIm = new double[P][]; xRe = new double[P][]; xIm = new double[P][];
        for (int p = 0; p < P; p++)
        {
            hRe[p] = new double[N]; hIm[p] = new double[N]; xRe[p] = new double[N]; xIm[p] = new double[N];
            for (int i = 0; i < B && p * B + i < h.Length; i++) hRe[p][i] = h[p * B + i];
            fft.Run(hRe[p], hIm[p], false);
        }
        inBuf = new double[N]; accRe = new double[N]; accIm = new double[N]; tRe = new double[N]; tIm = new double[N];
    }
    public void Process(double[] x, int n)
    {
        if (n != B) throw new InvalidOperationException("blocco FIR errato");
        Array.Copy(inBuf, B, inBuf, 0, B);
        Array.Copy(x, 0, inBuf, B, B);
        head = (head + P - 1) % P;
        var r = xRe[head]; var im = xIm[head];
        Array.Copy(inBuf, r, N); Array.Clear(im, 0, N);
        fft.Run(r, im, false);
        Array.Clear(accRe, 0, N); Array.Clear(accIm, 0, N);
        for (int p = 0; p < P; p++)
        {
            int s = (head + p) % P; var ar = xRe[s]; var ai = xIm[s]; var br = hRe[p]; var bi = hIm[p];
            for (int i = 0; i < N; i++) { accRe[i] += ar[i] * br[i] - ai[i] * bi[i]; accIm[i] += ar[i] * bi[i] + ai[i] * br[i]; }
        }
        Array.Copy(accRe, tRe, N); Array.Copy(accIm, tIm, N);
        fft.Run(tRe, tIm, true);
        Array.Copy(tRe, B, x, 0, B);
    }
}

// Compressore / limitatore semplice a picco (simile al DynamicsCompressor di Web Audio)
public sealed class Dynamics
{
    readonly double thr, knee, ratio, att, rel; double env = 0;
    public Dynamics(double thresholdDb, double kneeDb, double ratio, double attackS, double releaseS, double fs)
    {
        thr = thresholdDb; knee = kneeDb; this.ratio = ratio;
        att = Math.Exp(-1.0 / (Math.Max(1e-4, attackS) * fs)); rel = Math.Exp(-1.0 / (Math.Max(1e-3, releaseS) * fs));
    }
    double GainDb(double inDb)
    {
        double over = inDb - thr;
        if (knee > 0 && Math.Abs(over) <= knee / 2) return -(1 - 1 / ratio) * (over + knee / 2) * (over + knee / 2) / (2 * knee);
        if (over <= 0) return 0;
        return -(1 - 1 / ratio) * over;
    }
    // i canali ks lavorano insieme: comanda il più forte e scendono tutti della stessa quantità, così il rapporto tra loro non cambia
    public void Process(double[][] x, int[] ks, int n)
    {
        for (int i = 0; i < n; i++)
        {
            double a = 0; foreach (int k in ks) a = Math.Max(a, Math.Abs(x[k][i]));
            env = a > env ? att * env + (1 - att) * a : rel * env + (1 - rel) * a;
            if (env < 1e-9) continue;
            double gdb = GainDb(20 * Math.Log10(env));
            if (gdb < 0) { double g = Math.Pow(10, gdb / 20); foreach (int k in ks) x[k][i] *= g; }
        }
    }
}

// Configurazione inviata dall'interfaccia
// Upmix stereo -> 5.1/7.1 adattivo, frequenza per frequenza (STFT, 1024 punti, metà sovrapposti, finestra seno: latenza 1024 campioni).
// Per ogni banda stima quanto L e R sono uguali e in fase (sorgente al centro: la voce) e quanto sono scorrelati (ambienza):
//  - la parte al centro si toglie da L e R e va al centrale  (stili 'full' e 'center')
//  - la parte scorrelata di L e di R va ai surround del suo lato, mai in controfase  (stili 'full' e 'amb')
// Sotto i 90 Hz tutto resta davanti (poi ci pensa la gestione dei bassi).
public sealed class Upmixer
{
    public const int N = 1024, H = N / 2;
    readonly Fft fft = new(N);
    readonly double[] win = new double[N], inL = new double[N], inR = new double[N];
    readonly double[][] acc = new double[8][], outQ = new double[8][];
    readonly double[] pll = new double[N / 2 + 1], prr = new double[N / 2 + 1], plrRe = new double[N / 2 + 1], plrIm = new double[N / 2 + 1], wc = new double[N / 2 + 1], ga = new double[N / 2 + 1];
    readonly double[] re = new double[N], im = new double[N];
    readonly double[][] sr = new double[8][], si = new double[8][];   // spettri delle 8 uscite (metà positiva)
    readonly bool cen, amb, n7; readonly int kLo; int pos;
    public readonly double[][] Out = new double[8][];
    public const double CenterGain = 1.41421356, SideAmb = 1.0, BackAmb = 0.7, Lambda = 0.7;   // ambienza presente: con coerenza 0,8 (musica vera) i surround stanno circa 3,5 dB sotto i frontali, non 9
    public Upmixer(double fs, string style, bool n7, int block)
    {
        cen = style != "amb"; amb = style != "center"; this.n7 = n7;
        kLo = (int)Math.Ceiling(90.0 * N / fs);
        for (int i = 0; i < N; i++) win[i] = Math.Sin(Math.PI * (i + 0.5) / N);
        for (int k = 0; k < 8; k++) { acc[k] = new double[N]; outQ[k] = new double[H]; sr[k] = new double[N / 2 + 1]; si[k] = new double[N / 2 + 1]; Out[k] = new double[block]; }
    }
    public void Process(double[] l, double[] r, int n)
    {
        for (int i = 0; i < n; i++)
        {
            inL[H + pos] = l[i]; inR[H + pos] = r[i];
            for (int k = 0; k < 8; k++) Out[k][i] = outQ[k][pos];
            if (++pos == H) { Frame(); pos = 0; }
        }
    }
    void Frame()
    {
        for (int i = 0; i < N; i++) { re[i] = inL[i] * win[i]; im[i] = inR[i] * win[i]; }
        Array.Copy(inL, H, inL, 0, H); Array.Copy(inR, H, inR, 0, H);
        fft.Run(re, im, false);
        for (int k = 0; k < 8; k++) { Array.Clear(sr[k]); Array.Clear(si[k]); }
        for (int b = 0; b <= N / 2; b++)
        {
            int c = (N - b) & (N - 1);
            // due segnali reali in una FFT: L = (Z[b] + conj Z[N-b]) / 2, R = (Z[b] - conj Z[N-b]) / 2i
            double lr = (re[b] + re[c]) * 0.5, li = (im[b] - im[c]) * 0.5, rr = (im[b] + im[c]) * 0.5, ri = (re[c] - re[b]) * 0.5;
            double a = Lambda, q = 1 - a;
            pll[b] = a * pll[b] + q * (lr * lr + li * li); prr[b] = a * prr[b] + q * (rr * rr + ri * ri);
            plrRe[b] = a * plrRe[b] + q * (lr * rr + li * ri); plrIm[b] = a * plrIm[b] + q * (li * rr - lr * ri);
            double sum = pll[b] + prr[b] + 1e-20, cross = Math.Sqrt(plrRe[b] * plrRe[b] + plrIm[b] * plrIm[b]);
            double coh = Math.Min(1, cross / Math.Sqrt(pll[b] * prr[b] + 1e-30));       // 1 = stesso suono nei due lati
            double psi = Math.Max(0, 2 * plrRe[b] / sum);                                 // 1 = stesso suono, stesso livello, in fase (al centro)
            double w = 0, g = 0;
            if (b >= kLo)
            {
                if (cen) { w = psi * psi; w *= w; }                                       // solo le sorgenti davvero al centro
                if (amb) g = Math.Pow(Math.Max(0, 1 - coh), 0.25) * (2 * Math.Sqrt(pll[b] * prr[b]) / sum);   // ambienza: radice quarta, così anche con coerenza alta (musica vera) i surround si sentono; voce (coerenza 1) resta fuori
            }
            wc[b] = 0.6 * wc[b] + 0.4 * w; ga[b] = 0.6 * ga[b] + 0.4 * g; w = wc[b]; g = ga[b];
            double cr = w * (lr + rr) * 0.5, ci = w * (li + ri) * 0.5;                    // la parte al centro
            double fl = lr - cr, fli = li - ci, fr = rr - cr, fri = ri - ci;              // davanti, senza la parte al centro
            sr[0][b] = fl; si[0][b] = fli; sr[1][b] = fr; si[1][b] = fri;
            sr[2][b] = cr * 2 * CenterGain * 0.5; si[2][b] = ci * 2 * CenterGain * 0.5;
            if (amb)
            {
                double s = g * SideAmb; sr[4][b] = fl * s; si[4][b] = fli * s; sr[5][b] = fr * s; si[5][b] = fri * s;
                if (n7) { double t = g * BackAmb; sr[6][b] = fl * t; si[6][b] = fli * t; sr[7][b] = fr * t; si[7][b] = fri * t; }
            }
        }
        // ritorno nel tempo: due uscite reali per ogni FFT inversa (A + iB)
        for (int p = 0; p < 8; p += 2)
        {
            int a = p, bq = p + 1;
            for (int b = 0; b <= N / 2; b++)
            {
                re[b] = sr[a][b] - si[bq][b]; im[b] = si[a][b] + sr[bq][b];
                if (b > 0 && b < N / 2) { int c = N - b; re[c] = sr[a][b] + si[bq][b]; im[c] = -si[a][b] + sr[bq][b]; }
            }
            fft.Run(re, im, true);
            var A = acc[a]; var Bq = acc[bq];
            for (int i = 0; i < N; i++) { A[i] += re[i] * win[i]; Bq[i] += im[i] * win[i]; }
        }
        for (int k = 0; k < 8; k++) { Array.Copy(acc[k], 0, outQ[k], 0, H); Array.Copy(acc[k], H, acc[k], 0, H); Array.Clear(acc[k], H, H); }
    }
    // All Channels (Alessandro 2026-12-21): non è un vero 5.1, lo stereo suona su tutte le casse allo stesso livello.
    // Matrice identica a app/dsp.js: L->L,Ls,Lr; R->R,Rs,Rr a 0 dB; centrale=0,595*(L+R) (voce mono +1,5 dB,
    // stereo largo scorrelato -1,5 dB: con /2 era 0/-3, con /radice(2) +3/0); sub fuori (gestione bassi).
    public static double[][] AllChannelsMatrix(bool n7)
    {
        var m = new double[8][]; for (int k = 0; k < 8; k++) m[k] = new double[8];
        m[0][0] = 1; m[1][1] = 1; m[2][0] = m[2][1] = 0.595; m[4][0] = 1; m[5][1] = 1;
        if (n7) { m[6][0] = 1; m[7][1] = 1; }
        return m;
    }
    // autoverifica (RoomCurveEngine.exe --test-upmix): livelli All Channels tutti uguali
    public static bool SelfTest(Action<string> say)
    {
        bool ok = true;
        void Check(bool c, string m) { say((c ? "ok  " : "NO  ") + m); if (!c) ok = false; }
        foreach (bool n7 in new[] { false, true })
        {
            var m = AllChannelsMatrix(n7);
            double Db(double g) => 20 * Math.Log10(Math.Abs(g) + 1e-12);
            say($"All Channels {(n7 ? "7.1" : "5.1")}: L {Db(m[0][0]):0.0} R {Db(m[1][1]):0.0} C(voce) {Db(m[2][0] + m[2][1]):0.0} SL {Db(m[4][0]):0.0} SR {Db(m[5][1]):0.0}" + (n7 ? $" BL {Db(m[6][0]):0.0} BR {Db(m[7][1]):0.0}" : "") + " dB");
            Check(m[0][0] == 1 && m[1][1] == 1 && m[4][0] == 1 && m[5][1] == 1 && (!n7 || (m[6][0] == 1 && m[7][1] == 1)), "frontali, surround e posteriori tutti a 0 dB, stesso livello");
            Check(Math.Abs(Db(m[2][0] + m[2][1]) - 1.5) < 0.1, "voce al centro (L=R): centrale +1,5 dB, stereo largo -1,5 dB (errore diviso, non -3)");
            Check(m[3][0] == 0 && m[3][1] == 0, "sub fuori da All Channels: riceve i bassi dalla gestione dei bassi");
            double maxRow = 0; for (int k = 0; k < 8; k++) { double sum = 0; for (int j = 0; j < 8; j++) sum += Math.Abs(m[k][j]); maxRow = Math.Max(maxRow, sum); }
            Check(maxRow <= 1.19, "picco massimo +1,5 dB sul centrale, coperto dal margine automatico");
        }
        return ok;
    }
}
public sealed class GraphConfig
{
    public StanzaConfig Fx { get; set; }   // regolazioni d'ascolto (Stanza.cs); assente = niente
    public int Layout { get; set; } = 6;                 // canali usati: 6 (5.1) o 8 (7.1)
    public bool Bypass { get; set; }
    public bool Measuring { get; set; }                  // si sta misurando: orologio fisso (vedi ClockReg)
    public string Upmix { get; set; } = "auto";          // off | on | auto
    public double DmNorm { get; set; } = 1;              // Normalizza downmix: fattore della matrice normalizzata (1 = spento) / Downmix normalization: scale factor of the normalized matrix (1 = off)
    public double[][] MatPass { get; set; }              // [uscita][ingresso] 8x8
    public double[][] MatUp { get; set; }                // matrice All Channels per lo stereo
    public double[][] MatFill { get; set; }              // matrice film 5.1 su 7.1: posteriori = surround, stesso livello
    public double[][] UpPost { get; set; }               // filtro dei surround creati dall'upmix (biquad)
    public double UpPostDelayMs { get; set; } = 12;
    public double[] UpDelayMs { get; set; }               // ritardo di ogni surround creato dall'upmix (diverso a destra e a sinistra)
    public string UpStyle { get; set; } = "full";        // full | center | amb
    public bool UpAdaptive { get; set; }                  // estrazione adattiva (STFT) al posto della matrice fissa
    public bool BmOn { get; set; }
    public double[][] BmHp { get; set; }                 // passa-alto dei principali
    public double[][] BmLp { get; set; }                 // passa-basso verso il sub
    public double[][] BmLfe { get; set; }                // passa-basso del canale LFE
    public double BmSubGain { get; set; } = 1;
    public ChannelConfig[] Ch { get; set; }
    public bool Night { get; set; }
    public bool NightOwn { get; set; }   // calibrazione salvata prima della 3.20.0: un compressore per cassa, com'era
    public bool LimOn { get; set; } = false;   // 3.11: spento di serie
    public double LimCeilDb { get; set; } = -1;
    public double MasterDb { get; set; }
    public bool Mute { get; set; }
    public double LipMs { get; set; }                    // ritardo audio generale (sincronia labiale), uguale per tutte le casse: vedi LipDelay
    public BassSupport[] Sup { get; set; }               // bassi attivi e sub in più: l'uscita del sub esce anche da queste casse
    public int BypassSub { get; set; }
    public double SubOwnDelayMs { get; set; }            // ritardo del sub principale dopo la presa per i sub in più / casse di supporto                   // durante la misura di un sub in più (8..12): LFE solo su quel sub
    public int[][] SubOut { get; set; }                  // [canale della scheda, canale interno 8..12]: dove escono i sub in più
    public ArtConfig Art { get; set; }                   // bassi per canale (null = gestione dei bassi di sempre)
}
// Bassi per canale: i bassi di ogni canale (già nel passa-basso dell'incrocio) escono da più casse, ognuna con il
// suo filtro, calcolato in RoomCurve sulle misure di tutti i punti. Si lavora a fs/Dec (1500 Hz a 48 kHz): si scende di frequenza
// con un passa-basso a fase lineare, si applicano i filtri, si risale con lo stesso passa-basso. Latenza fissa La-1 campioni più
// quella dentro ai filtri; il resto dell'audio è già ritardato della stessa quantità (in RoomCurve, nei ritardi dei canali).
// Stesso algoritmo di ArtProc in app/dsp.js (provato con le stesse prove).
public sealed class ArtConfig
{
    public int Dec { get; set; } = 32;
    public double[][][] Taps { get; set; }      // [canale d'ingresso 0..7][uscita 0..12] -> filtro a fs/Dec (null = niente)
    public double[][] Pre { get; set; }         // filtri sui bassi di ogni canale prima di distribuirli (es. i bassi del profilo)
}
public sealed class ArtProc
{
    readonly int dec, La, Q, T, nOut; readonly double[] aa;
    readonly int[] src; readonly double[][] xr, hd, ud; readonly double[][][] taps;
    public readonly bool[] Uses; public readonly double[][] Out;
    int w, ph, hw, uw;
    public static double[] Aa(int dec)
    {
        int L = 8 * dec + 1; double M = (L - 1) / 2.0, fc = 0.5 / dec, beta = 7, sum = 0; var h = new double[L];
        double I0(double x) { double s = 1, t = 1; for (int k = 1; k < 30; k++) { t *= (x / 2 / k) * (x / 2 / k); s += t; } return s; }
        for (int n = 0; n < L; n++) { double x = n - M, sinc = x == 0 ? 2 * fc : Math.Sin(2 * Math.PI * fc * x) / (Math.PI * x), r = x / M; h[n] = sinc * I0(beta * Math.Sqrt(Math.Max(0, 1 - r * r))) / I0(beta); sum += h[n]; }
        for (int n = 0; n < L; n++) h[n] /= sum; return h;
    }
    public ArtProc(ArtConfig c, int nOut, int block)
    {
        dec = Math.Max(2, c.Dec); aa = Aa(dec); La = aa.Length; Q = (La + dec - 1) / dec + 1; this.nOut = nOut;
        var list = new System.Collections.Generic.List<int>(); int tmax = 1; taps = new double[8][][]; Uses = new bool[nOut];
        for (int j = 0; j < 8 && c.Taps != null && j < c.Taps.Length; j++)
        {
            if (c.Taps[j] == null) continue; taps[j] = new double[nOut][]; bool any = false;
            for (int s = 0; s < nOut && s < c.Taps[j].Length; s++) { var t = c.Taps[j][s]; if (t == null || t.Length == 0) continue; taps[j][s] = t; any = true; Uses[s] = true; tmax = Math.Max(tmax, t.Length); }
            if (any) list.Add(j);
        }
        src = list.ToArray(); T = tmax; ph = dec - 1;
        xr = new double[8][]; hd = new double[8][]; foreach (var j in src) { xr[j] = new double[La]; hd[j] = new double[T]; }
        ud = new double[nOut][]; Out = new double[nOut][]; for (int s = 0; s < nOut; s++) { ud[s] = new double[Q]; Out[s] = new double[block]; }
    }
    public int Latency => La - 1;
    public void Process(double[][] inp, int n)
    {
        for (int i = 0; i < n; i++)
        {
            foreach (var j in src) xr[j][w] = inp[j] != null ? inp[j][i] : 0;
            if (++ph == dec)
            {
                ph = 0; hw = (hw + 1) % T; uw = (uw + 1) % Q;
                foreach (var j in src) { double d = 0; var x = xr[j]; for (int m = 0; m < La; m++) { int q = w - m; if (q < 0) q += La; d += aa[m] * x[q]; } hd[j][hw] = d; }
                for (int s = 0; s < nOut; s++)
                {
                    if (!Uses[s]) continue; double u = 0;
                    foreach (var j in src) { var t = taps[j][s]; if (t == null) continue; var h = hd[j]; int q = hw; for (int k = 0; k < t.Length; k++) { u += t[k] * h[q]; if (--q < 0) q = T - 1; } }
                    ud[s][uw] = u;
                }
            }
            for (int s = 0; s < nOut; s++)
            {
                if (!Uses[s]) { Out[s][i] = 0; continue; }
                double y = 0; int q = uw; var us = ud[s];
                for (int m = ph; m < La; m += dec) { y += aa[m] * us[q]; if (--q < 0) q = Q - 1; }
                Out[s][i] = y * dec;
            }
            if (++w == La) w = 0;
        }
    }
    // autoverifica: un seno a 40/120/250 Hz passa con lo stesso livello e La-1 campioni di ritardo
    public static bool SelfTest(Action<string> say)
    {
        bool ok = true; var cfg = new ArtConfig { Dec = 32, Taps = new double[8][][] };
        cfg.Taps[0] = new double[13][]; cfg.Taps[0][3] = new double[] { 1 }; cfg.Taps[0][8] = new double[] { 0, 0, 0, -0.5 };
        foreach (double f in new[] { 40.0, 120.0, 250.0 })
        {
            var a = new ArtProc(cfg, 13, 480); int N = 48000; var x = new double[N]; for (int i = 0; i < N; i++) x[i] = Math.Sin(2 * Math.PI * f * i / 48000);
            var y3 = new double[N]; var y8 = new double[N]; var inp = new double[8][]; var blk = new double[480];
            for (int s0 = 0; s0 < N; s0 += 480) { Array.Copy(x, s0, blk, 0, 480); inp[0] = blk; a.Process(inp, 480); Array.Copy(a.Out[3], 0, y3, s0, 480); Array.Copy(a.Out[8], 0, y8, s0, 480); }
            double e = 0, e0 = 0, c = 0; int L = a.Latency; for (int i = 24000; i < N; i++) { e += y3[i] * y3[i]; e0 += x[i] * x[i]; c += y3[i] * x[i - L]; }
            double db = 10 * Math.Log10(e / e0), corr = c / Math.Sqrt(e * e0);
            double e8 = 0; for (int i = 24000; i < N; i++) e8 += y8[i] * y8[i]; double db8 = 10 * Math.Log10(e8 / e0);
            bool good = Math.Abs(db) < 0.2 && corr > 0.999 && Math.Abs(db8 + 6.02) < 0.3;
            say($"{(good ? "ok  " : "NO  ")}bassi per canale, {f} Hz: livello {db:0.00} dB, allineamento {corr:0.0000}, secondo filtro {db8:0.00} dB (atteso -6,02)"); ok &= good;
        }
        return ok;
    }
}
public sealed class BassSupport
{
    public int Ch { get; set; }
    public double Gain { get; set; }                     // lineare, negativo = polarità invertita
    public double DelayMs { get; set; }
    public double[][] Hp { get; set; }                   // passa-alto per proteggere la cassa
    public string Fir { get; set; }                      // filtro MIMO dei bassi (Float32 in base64, opzionale): se c'è, livello/ritardo/polarità sono già dentro
}
public sealed class ChannelConfig
{
    public double Gain { get; set; } = 1;                // lineare, già con fase invertita e muto/solo
    public double DelayMs { get; set; }
    public double[][] Peq { get; set; }
    public string Fir { get; set; }                      // Float32 in base64 (opzionale)
    public string Spk { get; set; }                      // correzione della cassa: Float32 in base64, attiva anche in passante (opzionale)
    public double[][] BmHp { get; set; }                 // incrocio di questo canale: passa-alto (null = quello generale)
    public double[][] BmLp { get; set; }                 // incrocio di questo canale: passa-basso verso il sub (null = quello generale)
    public bool Large { get; set; }                      // diffusore "grande": nessun taglio, niente bassi al sub
}

// Il grafo completo; Process lavora su blocchi fissi di B campioni
public sealed class Graph
{
    public const int IN = 8, CH = 13;   // ingresso: 8 canali; uscita: 8 canali RoomCurve + 5 sub in più (S2..S6, canali 8..12)
    public readonly int B; readonly double fs;
    readonly GraphConfig cfg;
    readonly double[][] mp, mu, mf;
    readonly double[][] work = new double[CH][], tmp = new double[CH][];
    readonly Chain[] upPost = new Chain[CH]; readonly DelayLine[] upDelay = new DelayLine[CH];
    readonly Chain[] bmHp = new Chain[CH], bmLp = new Chain[CH]; readonly bool[] large = new bool[CH]; readonly Chain bmLfe; readonly double[] bass;
    readonly Chain[] peq = new Chain[CH]; readonly DelayLine[] delay = new DelayLine[CH];
    readonly PartConvolver[] fir = new PartConvolver[CH], spk = new PartConvolver[CH];
    // Notte: un compressore per coppia (davanti, surround, posteriori), uno per il centrale e uno per tutti i sub. Con uno per cassa un suono
    // 20 dB più forte a sinistra restava più forte solo di 5,6 dB: la scena si stringeva al centro. La voce resta per conto suo, al centrale.
    static readonly int[][] NightGroups = { new[] { 0, 1 }, new[] { 2 }, new[] { 4, 5 }, new[] { 6, 7 }, new[] { 3, 8, 9, 10, 11, 12 } };
    static readonly int[][] NightEach = Enumerable.Range(0, CH).Select(k => new[] { k }).ToArray();
    readonly int[][] nightKs = NightGroups; readonly Dynamics[] night;
    readonly LinkedLimiter limAll;   // limitatore unico per tutti i canali: un picco su una cassa abbassa tutte insieme (il centro non si sposta)
    readonly double[] gain = new double[CH];
    readonly double[] supG = new double[CH]; readonly DelayLine[] supD = new DelayLine[CH]; readonly Chain[] supHp = new Chain[CH]; readonly PartConvolver[] supFir = new PartConvolver[CH]; readonly double[] subOut; bool anySup; DelayLine subOwn;
    static readonly int[] Order = { 3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12 };   // prima il sub: le casse di supporto ne usano l'uscita
    public bool UpActive;   // All Channels attivo (stereo oppure riempimento 5.1->7.1)
    public bool UpFill;     // true: matrice di riempimento, false: matrice stereo
    public void SetUpMode(bool active, bool fill)
    {
        if (active == UpActive && (!active || fill == UpFill)) return;
        if (!active) { UpActive = false; return; }   // spegnimento graduale: upMix scende da 1, matrice invariata
        UpActive = true; UpFill = fill; upMix = 0;   // accensione/cambio graduale ~40 ms, mai di colpo
    }
    public double Master = 1;
    double curMaster = -1, upMix;          // volume e upmix cambiano con una rampa, mai di colpo
    readonly double dmNorm; double dmGain; bool dmMulti; int dmSilent, dmSilentSamples;   // Normalizza downmix: matrice intatta per stereo, normalizzata per multicanale, bloccata finché non c'è silenzio e poi solo stereo / Downmix normalization: untouched matrix for stereo, normalized for multichannel, latched until silence followed by stereo only
    readonly double[][] workU = new double[CH][];
    readonly Upmixer upx;
    readonly ArtProc art; readonly double[][] artIn = new double[8][]; readonly Chain[] artPre = new Chain[8];
    readonly StanzaFx fx; readonly Tetto tetto;
    public void CopyStateFrom(Graph g) { curMaster = g.curMaster; upMix = g.upMix; if (dmNorm == g.dmNorm) { dmGain = g.dmGain; dmMulti = g.dmMulti; dmSilent = g.dmSilent; } tetto?.Da(g.tetto); }

    public Graph(GraphConfig c, double fs, int block)
    {
        cfg = c; this.fs = fs; B = block;
        dmNorm = c.DmNorm > 1 ? c.DmNorm : 1; dmGain = dmNorm; dmMulti = false; dmSilentSamples = (int)(fs * 2); dmSilent = dmSilentSamples;
        for (int k = 0; k < CH; k++) { work[k] = new double[B]; tmp[k] = new double[B]; workU[k] = new double[B]; }
        mp = Fix(c.MatPass); mu = Fix(c.MatUp ?? c.MatPass); mf = Fix(c.MatFill ?? c.MatPass);
        if (c.UpAdaptive && c.Layout >= 6) upx = new Upmixer(fs, c.UpStyle ?? "full", c.Layout == 8, B);
        for (int k = 0; k < CH; k++)
        {
            upPost[k] = Chain.From(c.UpPost);
            upDelay[k] = new DelayLine(); upDelay[k].SetDelay((int)Math.Round((c.UpDelayMs != null && k < c.UpDelayMs.Length ? c.UpDelayMs[k] : c.UpPostDelayMs) * fs / 1000));
            var ch = c.Ch != null && k < c.Ch.Length ? c.Ch[k] : new ChannelConfig();
            bmHp[k] = Chain.From(ch.BmHp ?? c.BmHp);
            bmLp[k] = Chain.From(ch.BmLp ?? c.BmLp);
            large[k] = ch.Large;
            peq[k] = Chain.From(ch.Peq);
            delay[k] = new DelayLine(); delay[k].SetDelay((int)Math.Round(ch.DelayMs * fs / 1000));
            gain[k] = ch.Gain;
            if (!string.IsNullOrEmpty(ch.Fir))
            {
                try
                {
                    var bytes = Convert.FromBase64String(ch.Fir); var h = new float[bytes.Length / 4];
                    Buffer.BlockCopy(bytes, 0, h, 0, h.Length * 4);
                    if (h.Length > 0) fir[k] = new PartConvolver(h, B);
                }
                catch { fir[k] = null; }
            }
            if (!string.IsNullOrEmpty(ch.Spk)) spk[k] = SpkConv(ch.Spk, k);
        }
        if (c.Fx != null && !c.Measuring) { fx = new StanzaFx(c.Fx, fs, B); tetto = new Tetto(CH, B, fs); }
        bmLfe = Chain.From(c.BmLfe); bass = new double[B]; subOut = new double[B];
        if (c.NightOwn) nightKs = NightEach;
        if (c.Night) night = nightKs.Select(_ => new Dynamics(-32, 12, 4, 0.01, 0.35, fs)).ToArray();
        if (c.LimOn) limAll = new LinkedLimiter(c.LimCeilDb, 20, 0.001, 0.1, fs);
        if (c.Sup != null) foreach (var sp in c.Sup)
            if (sp != null && sp.Ch >= 0 && sp.Ch < CH && sp.Ch != 3 && sp.Gain != 0)
            { supG[sp.Ch] = sp.Gain; supD[sp.Ch] = new DelayLine(); supD[sp.Ch].SetDelay((int)Math.Round(sp.DelayMs * fs / 1000)); supHp[sp.Ch] = Chain.From(sp.Hp); anySup = true;
              if (!string.IsNullOrEmpty(sp.Fir))
              {
                  try { var bytes = Convert.FromBase64String(sp.Fir); var h = new float[bytes.Length / 4]; Buffer.BlockCopy(bytes, 0, h, 0, h.Length * 4); if (h.Length > 0) supFir[sp.Ch] = new PartConvolver(h, B); }
                  catch { supFir[sp.Ch] = null; }
              } }
        if (anySup && c.SubOwnDelayMs > 0) { subOwn = new DelayLine(); subOwn.SetDelay((int)Math.Round(c.SubOwnDelayMs * fs / 1000)); }
        if (c.Art != null && c.Art.Taps != null && c.BmOn) { art = new ArtProc(c.Art, CH, B); for (int j = 0; j < 8; j++) { artIn[j] = new double[B]; artPre[j] = Chain.From(c.Art.Pre); } }
        Master = (c.Mute ? 0 : Math.Pow(10, c.MasterDb / 20));
        UpActive = c.Upmix == "on"; upMix = UpActive ? 1 : 0;
    }
    // correzione della cassa: se il filtro non si legge si dice (e resta la configurazione di prima), non si suona senza in silenzio
    PartConvolver SpkConv(string b64, int k)
    {
        float[] h;
        try { var b = Convert.FromBase64String(b64); if (b.Length == 0 || b.Length % 4 != 0) throw new FormatException(); h = new float[b.Length / 4]; Buffer.BlockCopy(b, 0, h, 0, b.Length); }
        catch (FormatException) { throw new InvalidOperationException($"correzione della cassa: filtro del canale {k + 1} non leggibile"); }
        foreach (var v in h) if (!float.IsFinite(v)) throw new InvalidOperationException($"correzione della cassa: filtro del canale {k + 1} non valido");
        return new PartConvolver(h, B);
    }
    static double[][] Fix(double[][] m)
    {
        var r = new double[CH][];
        for (int k = 0; k < CH; k++) { r[k] = new double[IN]; if (m == null) { if (k < IN) r[k][k] = 1; } else if (k < m.Length && m[k] != null) for (int i = 0; i < IN && i < m[k].Length; i++) r[k][i] = m[k][i]; }
        return r;
    }

    // in: [8][B] canali in ordine Cinema (L R C LFE Ls Rs Lr Rr) -> out: [8][B]
    public void Process(double[][] input, double[][] output)
    {
        int n = B, used = cfg.Layout >= 8 ? 8 : 6;
        if (cfg.Bypass)
        {
            var da = input;
            // correzione spenta con una levetta di Suono mossa: gli effetti sul programma ci sono lo stesso, così Prima e Dopo differiscono solo per la correzione
            if (fx != null) { for (int k = 0; k < IN; k++) Array.Copy(input[k], work[k], n); fx.Process(work, used, n); da = work; }
            for (int k = 0; k < CH; k++) for (int i = 0; i < n; i++) output[k][i] = k < used ? da[k][i] * Master : 0;
            if (used == 6) for (int i = 0; i < n; i++) { output[4][i] += input[6][i] * 0.7071 * Master; output[5][i] += input[7][i] * 0.7071 * Master; }
            // misura di un sub in più: il segnale del canale LFE va solo a quel sub
            if (cfg.BypassSub >= IN && cfg.BypassSub < CH) { Array.Copy(output[3], output[cfg.BypassSub], n); Array.Clear(output[3], 0, n); }
            for (int k = 0; k < used; k++) spk[k]?.Process(output[k], n);   // la correzione della cassa resta: la stanza si misura con lei
            tetto?.Process(output, n);
            return;
        }
        // 1) matrice (con passaggio graduale, ~40 ms, quando l'upmix si accende o si spegne)
        double upT = UpActive ? 1 : 0, u0 = upMix, step = 1.0 / 2048;
        bool blend = u0 != upT;
        if (upx != null && (blend || upT == 1)) upx.Process(input[0], input[1], n);
        for (int k = 0; k < CH; k++)
        {
            var w = work[k]; Array.Clear(w, 0, n);
            if (k >= used) continue;
            var mt = UpFill ? mf : mu;
            var m = (blend || upT == 0) ? mp : mt;
            if (upx != null && !blend && upT == 1) { if (k < 8) Array.Copy(upx.Out[k], w, n); }
            else for (int j = 0; j < IN; j++) { double g = m[k][j]; if (g == 0) continue; var x = input[j]; for (int i = 0; i < n; i++) w[i] += g * x[i]; }
            if (!blend && upT == 1 && k >= 4) { upDelay[k].Process(w, n); upPost[k].Process(w, n); }
            if (blend)
            {
                var wu = workU[k]; Array.Clear(wu, 0, n);
                if (upx != null) { if (k < 8) Array.Copy(upx.Out[k], wu, n); }
                else for (int j = 0; j < IN; j++) { double g = mt[k][j]; if (g == 0) continue; var x = input[j]; for (int i = 0; i < n; i++) wu[i] += g * x[i]; }
                if (k >= 4) { upDelay[k].Process(wu, n); upPost[k].Process(wu, n); }
                double u = u0;
                for (int i = 0; i < n; i++) { u = upT > u ? Math.Min(upT, u + step) : Math.Max(upT, u - step); w[i] = w[i] * (1 - u) + wu[i] * u; }
            }
        }
        if (blend) { double u = u0; for (int i = 0; i < n; i++) u = upT > u ? Math.Min(upT, u + step) : Math.Max(upT, u - step); upMix = u; }
        if (dmNorm > 1)
        {
            // come mpv: una volta visto un segnale multicanale si resta sulla matrice normalizzata anche
            // durante il silenzio e i passaggi di soli L/R; si torna stereo solo dopo 2 s di silenzio
            // su tutti i canali seguiti da un ingresso solo L/R
            // like mpv: once a multichannel signal is seen, stay on the normalized matrix through silence
            // and L/R-only passages; return to stereo only after 2 s of all-channel silence followed by
            // stereo-only input
            bool multi = false, front = false, midAny = false, any = false;
            for (int j = 0; j < 8; j++)
                for (int i = 0; i < n; i++)
                {
                    double a = Math.Abs(input[j][i]);
                    if (a >= 1e-5) { any = true; if (j >= 2) midAny = true; }
                    if (a >= 1e-4) { if (j < 2) front = true; else multi = true; }
                }
            bool hadLongSilence = dmSilent >= dmSilentSamples;
            if (any)
            {
                dmSilent = 0;
                if (multi) { if (hadLongSilence && !dmMulti) dmGain = 1.0; dmMulti = true; }
                else if (dmMulti && hadLongSilence && front && !midAny) { dmMulti = false; dmGain = dmNorm; }
            }
            else dmSilent = Math.Min(dmSilentSamples, dmSilent + n);
            double target = dmMulti ? 1.0 : dmNorm;
            double dstep = (dmNorm - 1.0) / Math.Max(1, (int)(fs * 0.02));
            double g = dmGain;
            for (int i = 0; i < n; i++)
            {
                g = target < g ? Math.Max(target, g - dstep) : Math.Min(target, g + dstep);
                for (int k = 0; k < used; k++) work[k][i] *= g;
            }
            dmGain = g;
        }
        fx?.Process(work, used, n);   // dopo la matrice (work ha il programma per canale), prima di bassi e correzione
        // 2) gestione dei bassi
        if (cfg.BmOn)
        {
            Array.Clear(bass, 0, n);
            for (int k = 0; k < used; k++)
            {
                if (k == 3 || large[k]) continue;
                var w = work[k]; var t = tmp[k];
                Array.Copy(w, t, n);
                bmLp[k].Process(t, n);                       // ogni canale ha il suo incrocio verso il sub
                if (art != null) { Array.Copy(t, artIn[k], n); artPre[k].Process(artIn[k], n); }
                else for (int i = 0; i < n; i++) bass[i] += t[i];
                bmHp[k].Process(w, n);
            }
            var lfe = work[3]; bmLfe.Process(lfe, n);
            if (art != null) { Array.Copy(lfe, artIn[3], n); artPre[3].Process(artIn[3], n); Array.Clear(lfe, 0, n); }
            if (art != null) art.Process(artIn, n);   // bassi per canale: ognuno ha già il suo percorso verso tutte le casse
            else for (int i = 0; i < n; i++) lfe[i] += bass[i] * cfg.BmSubGain;
        }
        // 3) catena di ogni canale
        double m0 = curMaster < 0 ? Master : curMaster, m1 = Master;
        foreach (int k in Order)
        {
            var w = work[k]; var o = output[k];
            if (k >= used && k < IN) { Array.Clear(o, 0, n); continue; }
            if (k >= IN && supG[k] == 0 && !(art != null && art.Uses[k])) { Array.Clear(o, 0, n); continue; }   // sub in più non usato
            double g = gain[k];
            if (m0 == m1) { double gm = g * m1; for (int i = 0; i < n; i++) w[i] *= gm; }
            else for (int i = 0; i < n; i++) w[i] *= g * (m0 + (m1 - m0) * (i + 1) / n);
            delay[k].Process(w, n);
            peq[k].Process(w, n);
            fir[k]?.Process(w, n);
            if (anySup)
            {
                if (k == 3) { Array.Copy(w, subOut, n); subOwn?.Process(w, n); }
                else if (supG[k] != 0) { var t = tmp[k]; Array.Copy(subOut, t, n); supHp[k].Process(t, n); supD[k].Process(t, n); supFir[k]?.Process(t, n); double sg = supG[k]; for (int i = 0; i < n; i++) w[i] += sg * t[i]; }
            }
            if (art != null && art.Uses[k] && g != 0)   // bassi per canale: filtri calcolati sulla cassa vera, si aggiunge solo il volume
            {
                var a = art.Out[k];
                if (m0 == m1) for (int i = 0; i < n; i++) w[i] += a[i] * m1;
                else for (int i = 0; i < n; i++) w[i] += a[i] * (m0 + (m1 - m0) * (i + 1) / n);
            }
            spk[k]?.Process(w, n);   // sul segnale completo della cassa, bassi aggiunti compresi
            Array.Copy(w, o, n);
        }
        if (night != null) for (int j = 0; j < night.Length; j++) night[j].Process(output, nightKs[j], n);
        limAll?.Process(output, n, CH);
        tetto?.Process(output, n);
        curMaster = m1;
    }

    // autoverifica (RoomCurveEngine.exe --test-upmix): con «Notte» un suono spostato a sinistra resta a sinistra, e i sub restano in proporzione
    public static bool NightSelfTest(Action<string> say)
    {
        bool ok = true; const int B = 480, N = 48000; void Check(bool c, string m) { say((c ? "ok  " : "NO  ") + m); if (!c) ok = false; }
        double[] Run(double[] amp, BassSupport[] sup = null)
        {
            var c = new GraphConfig { Layout = 8, Upmix = "off", BmOn = false, Night = true, Sup = sup, Ch = new ChannelConfig[CH] }; for (int k = 0; k < CH; k++) c.Ch[k] = new ChannelConfig();
            var g = new Graph(c, 48000, B); var x = new double[IN][]; var o = new double[CH][]; var pk = new double[CH];
            for (int k = 0; k < IN; k++) x[k] = new double[B]; for (int k = 0; k < CH; k++) o[k] = new double[B];
            for (int s = 0; s < N; s += B)
            {
                for (int k = 0; k < IN; k++) for (int i = 0; i < B; i++) x[k][i] = amp[k] * Math.Sin(2 * Math.PI * 1000 * (s + i) / 48000);
                g.Process(x, o); if (s >= N / 2) for (int k = 0; k < CH; k++) for (int i = 0; i < B; i++) pk[k] = Math.Max(pk[k], Math.Abs(o[k][i]));
            }
            return pk;
        }
        double Db(double v) => 20 * Math.Log10(v + 1e-12);
        foreach (var (a, b, n) in new[] { (0, 1, "sinistra e destra"), (4, 5, "surround"), (6, 7, "posteriori") })
        { var amp = new double[IN]; amp[a] = 0.316; amp[b] = 0.0316; var y = Run(amp); double d = Db(y[a]) - Db(y[b]); Check(Math.Abs(d - 20) < 0.1, $"Notte, {n}: un suono 20 dB più forte da un lato resta a {d:0.0} dB"); }
        { var y = Run(new double[] { 0.9, 0.9, 0.01, 0, 0, 0, 0, 0 }); Check(Math.Abs(Db(y[2]) + 40) < 0.1 && Db(y[0]) < -15, $"Notte: un'esplosione davanti scende ({Db(y[0]):0.0} dB) e la voce piano al centrale no ({Db(y[2]):0.0} dB)"); }
        { var y = Run(new double[] { 0, 0, 0, 0.5, 0, 0, 0, 0 }, new[] { new BassSupport { Ch = 8, Gain = 0.25 } }); double d = Db(y[8]) - Db(y[3]); Check(Math.Abs(d + 12.04) < 0.1, $"Notte: il secondo sub resta a {d:0.0} dB dal primo (regolato a -12,0)"); }
        return ok;
    }

    // autoverifica (RoomCurveEngine.exe --test-upmix): la correzione della cassa esce uguale con e senza passante, solo sulla sua cassa
    public static bool SpkSelfTest(Action<string> say)
    {
        bool ok = true; const int B = 512, N = 5120; void Check(bool c, string m) { say((c ? "ok  " : "NO  ") + m); if (!c) ok = false; }
        var h = new float[1000]; for (int i = 0; i < h.Length; i++) h[i] = (float)(Math.Cos(i * 0.7) * Math.Exp(-i / 200.0));
        var raw = new byte[h.Length * 4]; Buffer.BlockCopy(h, 0, raw, 0, raw.Length); string b64 = Convert.ToBase64String(raw);
        double[][] Run(bool bypass, string spk, double support)
        {
            var c = new GraphConfig { Layout = 6, Bypass = bypass, Upmix = "off", BmOn = false, Ch = new ChannelConfig[CH] }; for (int k = 0; k < CH; k++) c.Ch[k] = new ChannelConfig();
            c.Ch[0].Spk = spk; if (support != 0) c.Sup = new[] { new BassSupport { Ch = 0, Gain = support } };
            var g = new Graph(c, 48000, B); var y = new double[CH][]; var x = new double[IN][]; var o = new double[CH][];
            for (int k = 0; k < CH; k++) { y[k] = new double[N]; o[k] = new double[B]; }
            for (int s = 0; s < N; s += B)
            {
                for (int k = 0; k < IN; k++) { x[k] = new double[B]; if (s == 0 && k < 6) x[k][5] = 0.5; }
                g.Process(x, o); for (int k = 0; k < CH; k++) Array.Copy(o[k], 0, y[k], s, B);
            }
            return y;
        }
        double Err(double[] y, double gain) { double e = 0; for (int i = 0; i < N; i++) e = Math.Max(e, Math.Abs(y[i] - (i >= 5 && i - 5 < h.Length ? gain * h[i - 5] : 0))); return e; }
        foreach (bool by in new[] { false, true })
        {
            var y = Run(by, b64, 0); var y0 = Run(by, null, 0); double other = 0, off = 0;
            for (int k = 1; k < CH; k++) for (int i = 0; i < N; i++) other = Math.Max(other, Math.Abs(y[k][i] - y0[k][i]));
            for (int i = 0; i < N; i++) off = Math.Max(off, Math.Abs(y0[0][i] - (i == 5 ? 0.5 : 0)));
            Check(Err(y[0], 0.5) < 1e-7, $"correzione della cassa{(by ? " in passante (misura)" : "")}: esce il filtro, senza ritardo in più"); Check(other == 0, "le altre casse non cambiano"); Check(off < 1e-12, "senza filtro esce il segnale com'è");
        }
        // i bassi aggiunti alla cassa passano anche loro dal filtro: cassa + sub (stesso impulso) = doppio
        Check(Err(Run(false, b64, 1)[0], 1.0) < 1e-7, "correzione della cassa: anche sui bassi aggiunti alla cassa");
        foreach (var bad in new[] { "non base64!", "AAA=", Convert.ToBase64String(BitConverter.GetBytes(float.NaN)) })
        { string m = ""; try { Run(false, bad, 0); } catch (InvalidOperationException e) { m = e.Message; } Check(m.Contains("correzione della cassa"), "correzione della cassa: filtro rovinato = errore chiaro"); }
        return ok;
    }
}

// Ricampionatore a sinc finestrata (Kaiser, 128 coefficienti, 512 posizioni con interpolazione lineare tra due vicine).
// Prende l'audio dalla scheda virtuale al ritmo della scheda vera: compensa la differenza tra i due orologi e, se servono,
// frequenze diverse (44,1 <-> 48 <-> 96 kHz). Piatto entro 0,02 dB fino a 20 kHz in ogni posizione, spurie sotto i -100 dB.
// (Prima c'era un'interpolazione cubica: a seconda della posizione attenuava gli alti da 0 a -3 dB a 16 kHz, e la posizione
// cambia di continuo per la deriva degli orologi: gli alti "respiravano".) Copia identica in JavaScript: test/sincref.js.
public sealed class SincResampler
{
    public const int H = 64, W = 2 * H, Phases = 512;
    const double Beta = 9.0, Keep = 0.95;
    readonly double[] tab = new double[(Phases + 1) * W];
    public readonly double[] K = new double[W];
    static double I0(double x) { double s = 1, t = 1; for (int k = 1; k < 40; k++) { t *= (x / 2 / k) * (x / 2 / k); s += t; } return s; }
    // ratio = frequenza d'ingresso / frequenza d'uscita (nominale)
    public SincResampler(double ratio)
    {
        double fc = 0.5 * Math.Min(1.0, 1.0 / ratio) * Keep, ib = I0(Beta);
        for (int p = 0; p <= Phases; p++)
        {
            double t = p / (double)Phases, sum = 0;
            for (int j = 0; j < W; j++)
            {
                double x = (j - (H - 1)) - t;
                double s = x == 0 ? 2 * fc : Math.Sin(2 * Math.PI * fc * x) / (Math.PI * x), r = x / H;
                double w = Math.Abs(r) >= 1 ? 0 : I0(Beta * Math.Sqrt(1 - r * r)) / ib, v = s * w;
                tab[p * W + j] = v; sum += v;
            }
            for (int j = 0; j < W; j++) tab[p * W + j] /= sum;
        }
    }
    // coefficienti per un'uscita a distanza t (0..1) dopo il campione i0: si usano gli ingressi da i0-H+1 a i0+H
    public void Kernel(double t)
    {
        double q = t * Phases; int p = (int)q; if (p >= Phases) p = Phases - 1; if (p < 0) p = 0;
        double f = q - p; int a = p * W, b = a + W;
        for (int j = 0; j < W; j++) K[j] = tab[a + j] * (1 - f) + tab[b + j] * f;
    }
    public double At(double[] x, double pos)
    {
        int i0 = (int)Math.Floor(pos); Kernel(pos - i0); int s0 = i0 - H + 1; double y = 0;
        for (int j = 0; j < W; j++) { int i = s0 + j; if (i >= 0 && i < x.Length) y += K[j] * x[i]; }
        return y;
    }
    // autoverifica: livello di un seno (1-20 kHz) con gli orologi che derivano (+-0,3%), alle frequenze più comuni
    public static bool SelfTest(Action<string> say)
    {
        bool ok = true;
        foreach (var (fi, fo) in new[] { (48000.0, 48000.0), (44100.0, 48000.0), (48000.0, 44100.0), (96000.0, 48000.0) })
        {
            var R = new SincResampler(fi / fo); var parts = new List<string>(); double worst = 0;
            foreach (double f in new[] { 1000.0, 10000.0, 16000.0, 20000.0 })
            {
                int n = 40000; var x = new double[n]; for (int i = 0; i < n; i++) x[i] = Math.Sin(2 * Math.PI * f * i / fi);
                double p = H, a = 0, b = 0; int N = 8000;
                for (int i = 0; i < N; i++) { double y = R.At(x, p), ph = 2 * Math.PI * f * p / fi; a += y * Math.Sin(ph); b += y * Math.Cos(ph); p += fi / fo * (1 + 0.003 * Math.Sin(i / 700.0)); }
                double db = 20 * Math.Log10(Math.Sqrt(a * a + b * b) * 2 / N); worst = Math.Max(worst, Math.Abs(db)); parts.Add($"{f / 1000:0}k {db:0.000}");
            }
            bool good = worst < 0.05;
            say($"{(good ? "ok  " : "NO  ")}ricampionatore {fi / 1000:0.#} -> {fo / 1000:0.#} kHz: {string.Join("  ", parts)} dB"); ok &= good;
        }
        return ok;
    }
}

// Limitatore collegato: stessa curva del limitatore di prima (soglia, rapporto 20, attacco 1 ms, rilascio 100 ms), ma l'inviluppo
// è il più alto tra tutti i canali e la riduzione si applica a tutti insieme. Prima ogni cassa aveva il suo: un picco solo sulla
// sinistra abbassava solo la sinistra per un istante e il centro stereo si spostava a destra.
public sealed class LinkedLimiter
{
    readonly double thr, ratio, att, rel; double env = 0;
    public LinkedLimiter(double thresholdDb, double ratio, double attackS, double releaseS, double fs)
    {
        thr = thresholdDb; this.ratio = ratio;
        att = Math.Exp(-1.0 / (Math.Max(1e-4, attackS) * fs)); rel = Math.Exp(-1.0 / (Math.Max(1e-3, releaseS) * fs));
    }
    public void Process(double[][] x, int n, int chans)
    {
        for (int i = 0; i < n; i++)
        {
            double a = 0; for (int k = 0; k < chans; k++) { double v = Math.Abs(x[k][i]); if (v > a) a = v; }
            env = a > env ? att * env + (1 - att) * a : rel * env + (1 - rel) * a;
            if (env < 1e-9) continue;
            double over = 20 * Math.Log10(env) - thr; if (over <= 0) continue;
            double g = Math.Pow(10, -(1 - 1 / ratio) * over / 20);
            for (int k = 0; k < chans; k++) x[k][i] *= g;
        }
    }
    // autoverifica: un colpo forte solo a sinistra non cambia il rapporto sinistra/destra e il picco scende sotto la soglia
    public static bool SelfTest(Action<string> say)
    {
        int fs = 48000, N = fs / 2; var L = new double[N]; var R = new double[N];
        for (int i = 0; i < N; i++) { double s = Math.Sin(2 * Math.PI * 1000 * i / fs); L[i] = (i > fs / 8 && i < fs / 4 ? 2.0 : 0.5) * s; R[i] = 0.25 * s; }
        var x = new[] { (double[])L.Clone(), (double[])R.Clone() }; var lim = new LinkedLimiter(-1, 20, 0.001, 0.1, fs);
        for (int o = 0; o < N; o += 256) { var bl = new[] { new double[256], new double[256] }; int m = Math.Min(256, N - o); Array.Copy(x[0], o, bl[0], 0, m); Array.Copy(x[1], o, bl[1], 0, m); lim.Process(bl, m, 2); Array.Copy(bl[0], 0, x[0], o, m); Array.Copy(bl[1], 0, x[1], o, m); }
        double maxDev = 0, pk = 0;
        for (int i = fs / 8 + 960; i < fs / 4; i++) { if (Math.Abs(R[i]) > 0.1) maxDev = Math.Max(maxDev, Math.Abs(20 * Math.Log10(Math.Abs(x[0][i] / x[1][i])) - 20 * Math.Log10(Math.Abs(L[i] / R[i])))); pk = Math.Max(pk, Math.Abs(x[0][i])); }
        double pkDb = 20 * Math.Log10(pk); bool good = maxDev < 0.01 && pkDb < 0;
        say($"{(good ? "ok  " : "NO  ")}limitatore collegato: rapporto sinistra/destra invariato (scarto {maxDev:0.000} dB), picco {pkDb:0.0} dBFS");
        return good;
    }
}
