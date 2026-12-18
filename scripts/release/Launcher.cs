using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyProduct("Luma Browser")]
[assembly: AssemblyTitle("Luma")]

internal static class Launcher {
    [STAThread]
    private static int Main(string[] args) {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        bool test = args.Length == 1 && args[0] == "--test-window";
        var start = new ProcessStartInfo {
            FileName = Path.Combine(root, "runtime", "node.exe"),
            WorkingDirectory = Path.Combine(root, "app"),
            Arguments = test ? "scripts/e2e.mjs" : "apps/desktop/src/main.ts",
            UseShellExecute = false,
            CreateNoWindow = true
        };
        try {
            using (var app = Process.Start(start)) {
                app.WaitForExit();
                return app.ExitCode;
            }
        } catch (Exception error) {
            if (!test) MessageBox.Show(error.Message, "Luma", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
