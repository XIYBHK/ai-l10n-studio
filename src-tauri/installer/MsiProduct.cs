using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

// WiX UpgradeCode and main-file component from AI L10n Studio's x64 MSI.
// ProductCode changes on rebuild and must come from Windows Installer.
internal sealed class MsiProduct
{
    const string UpgradeCode = "{67F0465F-60C8-55EE-8913-0F9D62C056AC}";
    const string ApplicationFile = "{25C13C80-5E09-5C41-8959-087A9BC097A3}";
    internal readonly string Code;
    internal readonly string DirectoryPath;
    internal readonly Version Version;

    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    static extern int MsiEnumRelatedProducts(string upgrade, int reserved, int index, StringBuilder code);
    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    static extern int MsiGetComponentPath(string code, string component, StringBuilder path, ref int size);
    [DllImport("msi.dll", CharSet = CharSet.Unicode)]
    static extern int MsiGetProductInfo(string code, string property, StringBuilder result, ref int size);

    static string Read(string code, string property)
    {
        var value = new StringBuilder(512);
        int size = value.Capacity;
        int error = MsiGetProductInfo(code, property, value, ref size);
        if (error != 0) throw new Win32Exception(error);
        return value.ToString();
    }

    MsiProduct(string code)
    {
        var file = new StringBuilder(1024);
        int size = file.Capacity;
        if (MsiGetComponentPath(code, ApplicationFile, file, ref size) != 3 ||
            !String.Equals(Path.GetFileName(file.ToString()), "po-translator-gui.exe", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException(code);
        DirectoryPath = Path.GetDirectoryName(file.ToString());
        Version = Version.Parse(Read(code, "VersionString"));
        Code = code;
    }

    internal static MsiProduct Find()
    {
        MsiProduct product = null;
        for (int i = 0; ; i++)
        {
            var code = new StringBuilder(39);
            int error = MsiEnumRelatedProducts(UpgradeCode, 0, i, code);
            if (error == 259) return product; // ERROR_NO_MORE_ITEMS
            if (error != 0) throw new Win32Exception(error);
            string id = code.ToString();
            if (Read(id, "AssignmentType") != "1") continue;
            if (product != null || Read(id, "InstalledProductName") != "AI L10n Studio")
                throw new InvalidDataException(id);
            product = new MsiProduct(id);
        }
    }

    internal bool Matches(MsiProduct current)
    {
        return current != null && current.Code == Code && current.Version == Version &&
            String.Equals(DirectoryPath, current.DirectoryPath, StringComparison.OrdinalIgnoreCase);
    }

    internal bool Overlaps(string path)
    {
        var a = Path.GetFullPath(path).TrimEnd('\\') + "\\";
        var b = Path.GetFullPath(DirectoryPath).TrimEnd('\\') + "\\";
        return a.StartsWith(b, StringComparison.OrdinalIgnoreCase) ||
               b.StartsWith(a, StringComparison.OrdinalIgnoreCase);
    }
}
