package ru.imsit.chat;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.UUID;

/** Temporary, non-exported destination for the system camera. One URI grant per shot. */
public final class CaptureProvider extends ContentProvider {
    static final String AUTHORITY = "ru.imsit.chat.capture";

    static Uri create(Context context) throws IOException {
        File dir = new File(context.getCacheDir(), "captures");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException();
        File[] old = dir.listFiles();
        if (old != null) {
            long cutoff = System.currentTimeMillis() - 86400000L;
            for (File file : old) if (file.lastModified() < cutoff) file.delete();
        }
        String name = UUID.randomUUID().toString() + ".jpg";
        if (!new File(dir, name).createNewFile()) throw new IOException();
        return new Uri.Builder().scheme("content").authority(AUTHORITY).appendPath(name).build();
    }

    static File resolve(Context context, Uri uri) {
        String path = uri.getEncodedPath();
        if (!AUTHORITY.equals(uri.getAuthority()) || path == null || !path.matches("/[0-9a-f-]{36}[.]jpg"))
            throw new IllegalArgumentException();
        return new File(new File(context.getCacheDir(), "captures"), path.substring(1));
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "image/jpeg"; }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = resolve(getContext(), uri);
        if (!file.isFile()) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.parseMode(mode));
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        File file = resolve(getContext(), uri);
        String[] columns = projection != null ? projection
                : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor results = new MatrixCursor(columns);
        if (file.exists()) {
            MatrixCursor.RowBuilder row = results.newRow();
            for (String column : columns) {
                if (OpenableColumns.DISPLAY_NAME.equals(column)) row.add("Фото.jpg");
                else if (OpenableColumns.SIZE.equals(column)) row.add(file.length());
                else row.add(null);
            }
        }
        return results;
    }

    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { return 0; }
    @Override public int delete(Uri uri, String where, String[] args) { return 0; }
}
